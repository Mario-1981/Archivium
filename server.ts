import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import multer from 'multer';
import { z } from 'zod';
import {
  exportMariaDbMigrationDump,
  exportSqliteMigrationDump,
  getDatabasePublicStatus,
  getDb,
  getMariaDbSchemaSql,
  initDatabase,
  saveMariaDbProfileOnly,
  switchActiveDatabase,
  testMariaDbConnection,
  type DbAdapter,
} from './server/db/adapter.ts';
import { convertDatabase } from './server/db/migration.ts';
import {
  generateSearchableArchivePdf,
  removeArchivePdfFile,
} from './server/services/archivePdf.ts';
import {
  detectOfficeMimeFromBuffer,
  OFFICE_EXT_BY_MIME,
  OFFICE_EXTENSIONS,
  OFFICE_MIME_BY_EXT,
} from './server/services/office.ts';
import {
  addUserPdfPassword,
  decryptPdfBufferWithPassword,
  deleteUserPdfPassword,
  inspectPdfProtection,
  isPdfBuffer,
  listUserPdfPasswords,
  processIncomingPdfBuffer,
  tryDecryptPdfWithUserPasswordList,
} from './server/services/pdfProtection.ts';
import {
  buildOidcLogoutRequest,
  discoverOidcProvider,
  exchangeOidcAuthorizationCode,
  fetchOidcUserInfo,
  generatePkcePair,
  isPostQuantumOidcAlgorithm,
  POST_QUANTUM_OIDC_ALGORITHMS,
  SUPPORTED_OIDC_ALGORITHMS,
  testOidcProviderConnection,
  verifyOidcIdToken,
  type OidcRpLogoutRequest,
} from './server/services/oidc.ts';
import {
  deleteDocumentFile,
  deriveMasterKey32,
  generateStorageEncryptionKeyHex,
  getStorageEnvLocks,
  getStoragePublicStatus,
  hydrateStorageSecretsFromDb,
  loadPersistedStorageConfig,
  migrateStorageFiles,
  readDocumentFile,
  savePersistedStorageConfig,
  saveStorageSecretsToDb,
  storeDocumentFile,
  testStorageConnection,
  type StorageDriver,
} from './server/services/storage.ts';
import {
  cleanupEmptyImportSubdirectories,
  inspectLocalImportDirectory,
  resolveSafeImportFilePath,
  saveConfiguredLocalImportDir,
  validateLocalImportPath,
} from './server/services/localImport.ts';
import {
  computeTrashExpiryIso,
  formatSqlUtcTimestamp,
  getTrashStats,
  loadEffectiveTrashRetentionConfig,
  parseTrashRetentionDays,
  permanentlyDeleteDocument,
  purgeExpiredTrashDocuments,
  runPeriodicTrashPurge,
} from './server/services/trash.ts';
import {
  executeOwnershipTransfer,
  getUserOwnershipSummary,
} from './server/services/ownershipTransfer.ts';
import {
  ALL_PERMISSIONS,
  assertSafeExternalUrl,
  buildTotpSetupPayload,
  canAccessDocument,
  generateApiKey,
  generateRecoveryCodes,
  generateSessionToken,
  generateTotpSecret,
  getDocumentCapabilities,
  hashPassword,
  hashToken,
  hasAnyPermission,
  hasPermission,
  isValidUsername,
  loadAuthUser,
  normalizeUsername,
  verifyPassword,
  verifyTotpCode,
  type AuthUser,
  type DocumentCapabilities,
  type Permission,
} from './server/services/security.ts';
import {
  deleteTaxonomyLinksForItem,
  getScopedTaxonomyForUser,
  getVisibleTaxonomyIdSets,
  linkUserTaxonomyItem,
  unlinkUserTaxonomyItem,
  type DocumentTaxonomyKind,
} from './server/services/taxonomy.ts';
import {
  analyzeTaxonomyCleanupWithAi,
  answerSemanticQueryWithAi,
  cosineSimilarity,
  detectDocumentScanWithAi,
  generateEmbeddingWithAi,
  getAiRuntimeStatus,
  getSettingMap,
  isDateLikeTag,
  testAiApiConnection,
} from './server/services/ai.ts';
import {
  enqueueDocumentPipeline,
  enqueueJob,
  isWorkerBusy,
  recoverStuckJobs,
  stopWorkerAndDrain,
  type JobType,
} from './server/services/worker.ts';
import { seedInitialWorkspaceData } from './server/seed.ts';
import { getRustBackendStarterBundle } from './server/rustTemplate.ts';
import {
  MAX_MAX_UPLOAD_MB,
  MIN_MAX_UPLOAD_MB,
  getAllEnvLocks,
  getEffectiveMaxUploadBytes,
  getEffectiveMaxUploadMb,
  getLocalLoginPolicy,
  getSystemVariablesSnapshot,
  parseMaxUploadMb,
  resolveEffectiveAppSetting,
  resolveLocalLoginPolicyFromSettings,
  updateSystemVariables,
} from './server/services/systemVars.ts';
import {
  clearRuntimeCalendarSyncPassword,
  clearSavedCalendarSyncPassword,
  generateIcsCalendar,
  hasCalendarSyncPassword,
  normalizeExternalCalendarUrl,
  parseIcsEvents,
  runDueCalendarSyncs,
  saveCalendarSyncPassword,
  syncExternalCalendarSource,
  type CalendarSyncSourceRow,
  type ExportableCalendarEvent,
} from './server/services/ics.ts';
import {
  DEFAULT_EMAIL_PDF_KEYWORDS,
  LOCKABLE_MAIL_FIELDS,
  LOCKABLE_MAIL_FIELD_SET,
  MAIL_FIELD_LABELS_DE,
  assertSafeImapHost,
  clearRuntimeMailPassword,
  getEmailLedgerStats,
  hasMailAccountPassword,
  isMailAccountConnectionComplete,
  isMailAccountFullyLocked,
  isMailFieldLocked,
  parseEmailLedgerRetentionDays,
  parseImapFolders,
  parseLockedMailFields,
  pollEmailAccount,
  purgeExpiredEmailLedgerEntries,
  runDueEmailPolls,
  runPeriodicEmailLedgerPurge,
  sanitizeImapSkipTagsList,
  sanitizeImapTag,
  saveMailAccountPassword,
  serializeImapFolders,
  testImapConnectionAndListFolders,
  type EmailAccountRow,
  type EmailImportLogRow,
  type ImapSecurityMode,
  type LockableMailField,
  type MailPostAction,
} from './server/services/mail.ts';
import {
  decryptSecret,
  encryptSecret,
  getDbEncryptedAppSecret,
  getSecretVaultStatus,
  inspectRowEncryptedSecret,
  setDbEncryptedAppSecret,
} from './server/services/secretVault.ts';

interface AuthedRequest extends Request {
  user?: AuthUser;
  tokenHash?: string;
  isApiKey?: boolean;
  apiKeyId?: number;
}

const UPLOADS_DIR = path.resolve(process.cwd(), 'data', 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

const ALLOWED_EXTENSIONS = new Set([
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.txt',
  '.md',
  '.csv',
  '.json',
  ...OFFICE_EXTENSIONS,
]);

const SAFE_INLINE_PREVIEW_MIMES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
]);

function createUploadMiddleware(maxUploadBytes: number) {
  return multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: maxUploadBytes,
      files: 1,
    },
  }).any();
}

function inferMimeFromFilename(filename: string, fallback = 'application/octet-stream'): string {
  const ext = path.extname(filename || '').toLowerCase();
  if (OFFICE_MIME_BY_EXT[ext]) {
    return OFFICE_MIME_BY_EXT[ext];
  }
  switch (ext) {
    case '.pdf':
      return 'application/pdf';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    case '.txt':
      return 'text/plain';
    case '.md':
      return 'text/markdown';
    case '.csv':
      return 'text/csv';
    case '.json':
      return 'application/json';
    default:
      return fallback;
  }
}

function inferExtFromMime(mime: string): string {
  const clean = (mime || '').toLowerCase().split(';')[0].trim();
  if (OFFICE_EXT_BY_MIME[clean]) {
    return OFFICE_EXT_BY_MIME[clean];
  }
  switch (clean) {
    case 'application/pdf':
      return '.pdf';
    case 'image/png':
      return '.png';
    case 'image/jpeg':
    case 'image/jpg':
      return '.jpg';
    case 'image/webp':
      return '.webp';
    case 'image/gif':
      return '.gif';
    case 'text/plain':
      return '.txt';
    case 'text/markdown':
      return '.md';
    case 'text/csv':
      return '.csv';
    case 'application/json':
      return '.json';
    default:
      return '.bin';
  }
}

function detectMimeFromMagicBytes(buf: Buffer): string | null {
  if (!buf || buf.length < 4) return null;
  // PDF: %PDF-
  if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // GIF: GIF87a / GIF89a
  if (buf.length >= 6) {
    const head = buf.subarray(0, 6).toString('ascii');
    if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif';
  }
  // WebP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  // LibreOffice / OpenDocument (ODT/ODS/ODP), Microsoft Office OOXML (DOCX/XLSX/PPTX), RTF
  const officeMime = detectOfficeMimeFromBuffer(buf);
  if (officeMime) {
    return officeMime;
  }
  return null;
}

function extractFilenameFromHeadersOrQuery(req: Request): string {
  const fromQuery = typeof req.query.filename === 'string' ? req.query.filename.trim() : '';
  if (fromQuery) return path.basename(fromQuery).replace(/[\r\n\0]/g, '').slice(0, 240);

  const xFilename = typeof req.headers['x-filename'] === 'string' ? req.headers['x-filename'].trim() : '';
  if (xFilename) {
    let decoded = xFilename;
    try {
      decoded = decodeURIComponent(xFilename);
    } catch {
      // keep raw value
    }
    return path.basename(decoded).replace(/[\r\n\0]/g, '').slice(0, 240);
  }

  const cd = typeof req.headers['content-disposition'] === 'string' ? req.headers['content-disposition'] : '';
  if (cd) {
    const utf8Match = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(cd);
    if (utf8Match?.[1]) {
      try {
        return path.basename(decodeURIComponent(utf8Match[1].trim())).replace(/[\r\n\0]/g, '').slice(0, 240);
      } catch {
        // fall through
      }
    }
    const plainMatch = /filename\s*=\s*"?([^";]+)"?/i.exec(cd);
    if (plainMatch?.[1]) {
      return path.basename(plainMatch[1].trim()).replace(/[\r\n\0]/g, '').slice(0, 240);
    }
  }
  return '';
}

async function createSession(
  db: DbAdapter,
  userId: number,
  pending2fa = false,
  ssoMeta?: { providerId: number; idToken?: string | null }
): Promise<string> {
  const token = generateSessionToken();
  const tokenHash = hashToken(token);
  const ttlMs = pending2fa ? 5 * 60 * 1000 : 24 * 60 * 60 * 1000;
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();
  const ssoProviderId = ssoMeta?.providerId ?? null;
  let ssoIdTokenEnc: string | null = null;
  if (ssoProviderId && ssoMeta?.idToken && ssoMeta.idToken.trim().length > 0) {
    try {
      ssoIdTokenEnc = encryptSecret(
        `session_id_token:${userId}:${ssoProviderId}`,
        ssoMeta.idToken.trim()
      );
    } catch {
      ssoIdTokenEnc = null;
    }
  }
  await db.run(
    `INSERT INTO sessions (user_id, token_hash, pending_2fa, sso_provider_id, sso_id_token_enc, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [userId, tokenHash, pending2fa ? 1 : 0, ssoProviderId, ssoIdTokenEnc, expiresAt]
  );
  return token;
}

async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization;
  const xApiKey = typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'].trim() : '';

  let rawToken = '';
  if (authHeader && /^Bearer\s+/i.test(authHeader)) {
    rawToken = authHeader.replace(/^Bearer\s+/i, '').trim();
  } else if (authHeader && /^Token\s+/i.test(authHeader)) {
    rawToken = authHeader.replace(/^Token\s+/i, '').trim();
  } else if (xApiKey) {
    rawToken = xApiKey;
  }

  if (!rawToken) {
    res.status(401).json({ error: 'Nicht angemeldet. Bitte melden Sie sich an.' });
    return;
  }

  try {
    const db = getDb();
    const tokenHash = hashToken(rawToken);

    // Personal API Key authentication (prefix "arc_")
    if (rawToken.startsWith('arc_')) {
      const keyRow = await db.get<{
        id: number;
        user_id: number;
        scopes_json: string;
        expires_at: string | null;
      }>('SELECT id, user_id, scopes_json, expires_at FROM api_keys WHERE key_hash = ?', [
        tokenHash,
      ]);

      if (!keyRow) {
        res.status(401).json({ error: 'Ungültiger oder widerrufener API-Key.' });
        return;
      }
      if (keyRow.expires_at && new Date(keyRow.expires_at).getTime() < Date.now()) {
        res.status(401).json({ error: 'Dieser API-Key ist abgelaufen.' });
        return;
      }

      const user = await loadAuthUser(db, keyRow.user_id);
      if (!user) {
        res.status(401).json({ error: 'Benutzerkonto inaktiv oder nicht gefunden.' });
        return;
      }

      // Intersect user's current permissions with optional key scopes so a key can never escalate rights
      let scopedPermissions = user.permissions;
      try {
        const parsedScopes = JSON.parse(keyRow.scopes_json || '[]') as string[];
        if (Array.isArray(parsedScopes) && parsedScopes.length > 0) {
          const allowedSet = new Set(parsedScopes);
          scopedPermissions = user.permissions.filter((p) => allowedSet.has(p));
        }
      } catch {
        // fallback to user's live permissions
      }

      req.user = { ...user, permissions: scopedPermissions };
      req.tokenHash = tokenHash;
      req.isApiKey = true;
      req.apiKeyId = keyRow.id;

      void db
        .run('UPDATE api_keys SET last_used_at = ? WHERE id = ?', [
          new Date().toISOString(),
          keyRow.id,
        ])
        .catch(() => {});

      next();
      return;
    }

    // Standard interactive session authentication
    const session = await db.get<{
      id: number;
      user_id: number;
      pending_2fa: number;
      expires_at: string;
    }>('SELECT id, user_id, pending_2fa, expires_at FROM sessions WHERE token_hash = ?', [
      tokenHash,
    ]);

    if (!session || session.pending_2fa === 1 || new Date(session.expires_at).getTime() < Date.now()) {
      res.status(401).json({ error: 'Sitzung abgelaufen oder 2FA ausstehend.' });
      return;
    }

    const user = await loadAuthUser(db, session.user_id);
    if (!user) {
      res.status(401).json({ error: 'Benutzerkonto inaktiv oder nicht gefunden.' });
      return;
    }

    req.user = user;
    req.tokenHash = tokenHash;
    req.isApiKey = false;
    next();
  } catch (err) {
    console.error('Auth verification error:', err);
    res.status(500).json({ error: 'Authentifizierungsprüfung fehlgeschlagen.' });
  }
}

function requireInteractiveSession(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (req.isApiKey) {
    res.status(403).json({
      error: 'Diese Sicherheitsaktion erfordert eine interaktive Benutzersitzung und ist per API-Key nicht zulässig.',
    });
    return;
  }
  next();
}

function requirePermission(permission: Permission) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.user || !hasPermission(req.user, permission)) {
      res.status(403).json({ error: `Fehlende Berechtigung: ${permission}` });
      return;
    }
    next();
  };
}

function requireAnyPermission(permissions: Permission[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.user || !hasAnyPermission(req.user, permissions)) {
      res.status(403).json({
        error: `Keine ausreichende Berechtigung für diesen Bereich (${permissions.join(' oder ')}).`,
      });
      return;
    }
    next();
  };
}

async function generateNextAsn(db: DbAdapter): Promise<string> {
  const row = await db.get<{ max_id: number | null }>('SELECT MAX(id) as max_id FROM documents');
  const next = (row?.max_id || 0) + 1;
  return `ASN-${String(next).padStart(4, '0')}`;
}

async function enrichDocuments(
  db: DbAdapter,
  docs: Array<Record<string, unknown>>,
  currentUser?: AuthUser
): Promise<Array<Record<string, unknown>>> {
  if (docs.length === 0) return [];

  const users = await db.query<{ id: number; username: string; display_name: string; email: string | null }>(
    'SELECT id, username, display_name, email FROM users'
  );
  const userMap = new Map(users.map((u) => [u.id, u]));

  const allGroups = await db.query<{ id: number; name: string }>('SELECT id, name FROM user_groups');
  const groupMap = new Map(allGroups.map((g) => [g.id, g.name]));

  const corrs = await db.query<{ id: number; name: string }>('SELECT id, name FROM correspondents');
  const corrMap = new Map(corrs.map((c) => [c.id, c.name]));

  const types = await db.query<{ id: number; name: string }>('SELECT id, name FROM document_types');
  const typeMap = new Map(types.map((t) => [t.id, t.name]));

  const allTags = await db.query<{ id: number; name: string; color: string }>(
    'SELECT id, name, color FROM tags'
  );
  const tagMap = new Map(allTags.map((t) => [t.id, t]));

  const docTags = await db.query<{ document_id: number; tag_id: number }>(
    'SELECT document_id, tag_id FROM document_tags'
  );
  const tagsByDoc = new Map<number, Array<{ id: number; name: string; color: string }>>();
  for (const dt of docTags) {
    const t = tagMap.get(dt.tag_id);
    if (!t) continue;
    const list = tagsByDoc.get(dt.document_id) || [];
    list.push(t);
    tagsByDoc.set(dt.document_id, list);
  }

  const allPerms = await db.query<{
    id: number;
    document_id: number;
    principal_type: string;
    principal_id: number;
    access_level: string;
    can_read?: number | null;
    can_write?: number | null;
    can_delete?: number | null;
  }>(
    `SELECT id, document_id, principal_type, principal_id, access_level, can_read, can_write, can_delete
     FROM document_permissions`
  );
  const permsByDoc = new Map<
    number,
    Array<{
      id: number;
      document_id: number;
      principal_type: string;
      principal_id: number;
      principal_name: string | null;
      principal_username: string | null;
      access_level: string;
      can_read: boolean;
      can_write: boolean;
      can_delete: boolean;
    }>
  >();
  for (const p of allPerms) {
    const canRead =
      p.can_read !== undefined && p.can_read !== null
        ? Number(p.can_read) === 1
        : p.access_level === 'read' || p.access_level === 'write' || p.access_level === 'admin';
    const canWrite =
      p.can_write !== undefined && p.can_write !== null
        ? Number(p.can_write) === 1
        : p.access_level === 'write' || p.access_level === 'admin';
    const canDelete =
      p.can_delete !== undefined && p.can_delete !== null
        ? Number(p.can_delete) === 1
        : p.access_level === 'admin';
    const principalUser =
      p.principal_type === 'user' ? userMap.get(Number(p.principal_id)) || null : null;
    const principalName =
      p.principal_type === 'group'
        ? groupMap.get(Number(p.principal_id)) || null
        : principalUser?.display_name || null;
    const principalUsername = principalUser?.username || null;
    const list = permsByDoc.get(p.document_id) || [];
    list.push({
      id: p.id,
      document_id: p.document_id,
      principal_type: p.principal_type,
      principal_id: p.principal_id,
      principal_name: principalName,
      principal_username: principalUsername,
      access_level: p.access_level,
      can_read: canRead,
      can_write: canWrite,
      can_delete: canDelete,
    });
    permsByDoc.set(p.document_id, list);
  }

  const readAtByDoc = new Map<number, string>();
  if (currentUser) {
    const readRows = await db.query<{ document_id: number; read_at: string }>(
      'SELECT document_id, read_at FROM document_reads WHERE user_id = ?',
      [currentUser.id]
    );
    for (const r of readRows) {
      readAtByDoc.set(Number(r.document_id), String(r.read_at));
    }
  }

  return docs.map((d) => {
    const id = Number(d.id);
    const ownerId = d.owner_id ? Number(d.owner_id) : null;
    const owner = ownerId ? userMap.get(ownerId) : null;
    const { embedding_json: _ignored, ...rest } = d;
    const docPerms = permsByDoc.get(id) || [];

    let access: DocumentCapabilities | undefined;
    if (currentUser) {
      const isOwner = ownerId !== null && ownerId === currentUser.id;
      const hasManageAll = hasPermission(currentUser, 'documents.manage_all');
      const hasReadAll = hasPermission(currentUser, 'documents.read_all');
      const hasAssign = hasPermission(currentUser, 'documents.assign');
      const hasShare = hasPermission(currentUser, 'documents.share');

      if (hasManageAll) {
        access = {
          canRead: true,
          canDownload: true,
          canWrite: true,
          canDelete: true,
          canShare: true,
          canChangeOwner: true,
          isOwner,
        };
      } else {
        let sharedRead = false;
        let sharedWrite = false;
        let sharedDelete = false;
        for (const p of docPerms) {
          const matchesUser = p.principal_type === 'user' && Number(p.principal_id) === currentUser.id;
          const matchesGroup =
            p.principal_type === 'group' && currentUser.group_ids.includes(Number(p.principal_id));
          if (!matchesUser && !matchesGroup) continue;
          if (p.can_read) sharedRead = true;
          if (p.can_write) sharedWrite = true;
          if (p.can_delete) sharedDelete = true;
        }
        const canDownload = hasReadAll || isOwner || sharedRead;
        const canRead = canDownload || sharedWrite || sharedDelete;
        access = {
          canRead,
          canDownload,
          canWrite: (isOwner && hasPermission(currentUser, 'documents.write')) || sharedWrite,
          canDelete: (isOwner && hasPermission(currentUser, 'documents.delete')) || sharedDelete,
          canShare: (isOwner && (hasShare || hasAssign)) || (hasAssign && canRead),
          canChangeOwner: hasAssign && (isOwner || canRead),
          isOwner,
        };
      }
    }

    const deletedById = d.deleted_by ? Number(d.deleted_by) : null;
    const deletedByUser = deletedById ? userMap.get(deletedById) : null;

    const readAt = currentUser ? readAtByDoc.get(id) ?? null : null;
    const notesStr = typeof d.ocr_verification_notes === 'string' ? d.ocr_verification_notes : '';
    const rawTextStr = typeof d.ocr_raw_text === 'string' ? d.ocr_raw_text : '';
    const importSource: 'email_body' | 'email_attachment' | 'manual' =
      notesStr.startsWith('E-Mail als PDF gesichert') ||
      rawTextStr.includes('--- E-Mail-Inhalt ---')
        ? 'email_body'
        : notesStr.startsWith('Importiert aus E-Mail-Postfach')
          ? 'email_attachment'
          : 'manual';

    return {
      ...rest,
      has_embedding: Boolean(_ignored),
      is_read: currentUser ? readAtByDoc.has(id) : false,
      read_at: readAt,
      import_source: importSource,
      owner_name: owner?.display_name || 'Nicht zugewiesen',
      owner_username: owner?.username || null,
      owner_email: owner?.email || null,
      deleted_by_name: deletedByUser?.display_name || null,
      correspondent_name: d.correspondent_id ? corrMap.get(Number(d.correspondent_id)) || null : null,
      document_type_name: d.document_type_id ? typeMap.get(Number(d.document_type_id)) || null : null,
      tags: tagsByDoc.get(id) || [],
      permissions: docPerms,
      ...(access ? { access } : {}),
    };
  });
}

async function startServer(): Promise<void> {
  const db = await initDatabase();
  await hydrateStorageSecretsFromDb(db);
  await recoverStuckJobs(db);

  // Optional env-based initial admin bootstrap
  const userCount = await db.get<{ count: number }>('SELECT COUNT(*) as count FROM users');
  if ((userCount?.count || 0) === 0 && process.env.ADMIN_INITIAL_PASSWORD) {
    const res = await db.run(
      `INSERT INTO users (username, email, display_name, password_hash, permissions_json, totp_recovery_hashes)
       VALUES (?, NULL, ?, ?, ?, '[]')`,
      [
        'admin',
        'Administrator',
        hashPassword(process.env.ADMIN_INITIAL_PASSWORD),
        JSON.stringify(ALL_PERMISSIONS),
      ]
    );
    await seedInitialWorkspaceData(db, res.lastInsertRowid);
  }

  const app = express();
  let shuttingDown = false;

  app.use((req, res, next) => {
    if (!shuttingDown) {
      next();
      return;
    }
    res.setHeader('Connection', 'close');
    if (req.path === '/api/v1/health') {
      res.status(503).json({
        status: 'shutting_down',
        dbDriver: db.driver,
      });
      return;
    }
    res.status(503).json({
      error:
        'Server wird gerade heruntergefahren oder aktualisiert. Bitte versuchen Sie es in wenigen Sekunden erneut.',
    });
  });

  const defaultJsonParser = express.json({ limit: '5mb' });
  app.use((req, res, next) => {
    if (
      (req.method === 'POST' &&
        (req.path === '/api/v1/documents' ||
          req.path === '/api/v1/documents/upload' ||
          req.path === '/api/v1/ingest')) ||
      (req.method === 'PUT' && req.path === '/api/v1/ingest')
    ) {
      next();
      return;
    }
    defaultJsonParser(req, res, next);
  });

  // =========================================================================
  // Health & Auth Status
  // =========================================================================

  app.get('/api/v1/health', async (_req, res) => {
    try {
      await db.get<{ ok: number }>('SELECT 1 as ok');
      const ai = await getAiRuntimeStatus(db);
      res.status(200).json({
        status: 'ok',
        dbDriver: db.driver,
        aiEnabled: ai.enabled,
        aiProvider: ai.provider,
      });
    } catch {
      res.status(503).json({
        status: 'unhealthy',
        dbDriver: db.driver,
      });
    }
  });

  app.get('/api/v1/auth/status', async (_req, res) => {
    try {
      const count = await db.get<{ count: number }>('SELECT COUNT(*) as count FROM users');
      const ssoProviders = await db.query<{
        id: number;
        name: string;
        provider_type: string;
        issuer_url: string;
      }>(
        'SELECT id, name, provider_type, issuer_url FROM sso_providers WHERE enabled = 1 ORDER BY name ASC'
      );
      const passkeyCount = await db.get<{ count: number }>('SELECT COUNT(*) as count FROM passkeys');
      const localLoginPolicy = await getLocalLoginPolicy(db);
      res.json({
        needsSetup: (count?.count || 0) === 0,
        dbDriver: db.driver,
        dbStatus: (count?.count || 0) === 0 ? getDatabasePublicStatus() : undefined,
        hasPasskeys: (passkeyCount?.count || 0) > 0,
        localLoginEnabled: localLoginPolicy.enabled,
        ssoProviders,
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'Systemstatus konnte nicht geladen werden.' });
    }
  });

  // First-Run Setup Wizard: Test MariaDB before claiming admin (locked once any user exists)
  app.post('/api/v1/setup/test-mariadb', async (req, res) => {
    const existing = await db.get<{ count: number }>('SELECT COUNT(*) as count FROM users');
    if ((existing?.count || 0) > 0) {
      res.status(409).json({ error: 'Die Ersteinrichtung wurde bereits abgeschlossen.' });
      return;
    }

    const schema = z.object({
      host: z.string().min(1),
      port: z.coerce.number().int().min(1).max(65535).default(3306),
      user: z.string().min(1),
      password: z.string().optional().default(''),
      database: z.string().min(1).default('archivium'),
      ssl: z.boolean().optional().default(false),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Bitte alle MariaDB-Verbindungsfelder gültig ausfüllen.' });
      return;
    }

    try {
      const result = await testMariaDbConnection(
        {
          host: parsed.data.host,
          port: parsed.data.port,
          user: parsed.data.user,
          database: parsed.data.database,
          ssl: parsed.data.ssl,
        },
        parsed.data.password
      );
      res.json(result);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Verbindung zu MariaDB fehlgeschlagen.';
      res.status(400).json({ error: `MariaDB-Verbindungstest fehlgeschlagen: ${message}` });
    }
  });

  // First-Run Admin Claim Setup Wizard (atomic, self-locking once any user exists)
  app.post('/api/v1/auth/setup', async (req, res) => {
    const schema = z.object({
      username: z
        .string()
        .trim()
        .refine((v) => isValidUsername(v), {
          message:
            'Benutzername muss 3–64 Zeichen lang sein und darf nur Buchstaben, Ziffern sowie . _ - enthalten.',
        }),
      email: z
        .string()
        .trim()
        .optional()
        .nullable()
        .refine((v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), {
          message: 'Bitte eine gültige E-Mail-Adresse eingeben oder das Feld leer lassen.',
        }),
      displayName: z.string().min(2, 'Name muss mindestens 2 Zeichen lang sein.').max(120),
      password: z.string().min(8, 'Passwort muss mindestens 8 Zeichen lang sein.').max(128),
      seedSampleData: z.boolean().optional().default(true),
      dbDriver: z.enum(['sqlite', 'mariadb']).optional().default('sqlite'),
      sqliteFilename: z.string().max(120).optional(),
      mariadb: z
        .object({
          host: z.string().min(1),
          port: z.coerce.number().int().min(1).max(65535).default(3306),
          user: z.string().min(1),
          database: z.string().min(1).default('archivium'),
          ssl: z.boolean().optional().default(false),
        })
        .optional(),
      mariadbPassword: z.string().optional(),
      aiEnabled: z.boolean().optional().default(true),
      autoCategorize: z.boolean().optional().default(true),
      autoCalendar: z.boolean().optional().default(true),
      ocrLanguage: z.string().min(2).max(32).optional().default('deu+eng'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Ungültige Eingabe.' });
      return;
    }

    const existing = await db.get<{ count: number }>('SELECT COUNT(*) as count FROM users');
    if ((existing?.count || 0) > 0) {
      res.status(409).json({ error: 'Die Ersteinrichtung wurde bereits abgeschlossen.' });
      return;
    }

    const d = parsed.data;
    try {
      if (d.dbDriver === 'mariadb') {
        if (!d.mariadb) {
          res.status(400).json({ error: 'Bitte MariaDB-Verbindungsdaten angeben.' });
          return;
        }
        await switchActiveDatabase({
          driver: 'mariadb',
          mariadb: d.mariadb,
          mariadbPassword: d.mariadbPassword,
        });
        await hydrateStorageSecretsFromDb(db);
      } else if (d.sqliteFilename) {
        await switchActiveDatabase({
          driver: 'sqlite',
          sqliteFilename: d.sqliteFilename,
        });
        await hydrateStorageSecretsFromDb(db);
      }

      // Re-verify target database does not already have users
      const targetExisting = await db.get<{ count: number }>('SELECT COUNT(*) as count FROM users');
      if ((targetExisting?.count || 0) > 0) {
        res.status(409).json({
          error:
            'In der gewählten Zieldatenbank existiert bereits ein Benutzerkonto. Bitte melden Sie sich direkt an.',
        });
        return;
      }

      const normalizedEmail = d.email && d.email.trim() ? d.email.trim().toLowerCase() : null;
      const inserted = await db.run(
        `INSERT INTO users (username, email, display_name, password_hash, permissions_json, totp_recovery_hashes, last_login_at)
         VALUES (?, ?, ?, ?, ?, '[]', datetime('now'))`,
        [
          normalizeUsername(d.username),
          normalizedEmail,
          d.displayName.trim(),
          hashPassword(d.password),
          JSON.stringify(ALL_PERMISSIONS),
        ]
      );

      if (d.seedSampleData) {
        await seedInitialWorkspaceData(db, inserted.lastInsertRowid);
      } else {
        // Always ensure an Administratoren group exists for group-based permission management
        const existingAdminGroup = await db.get<{ id: number }>(
          'SELECT id FROM user_groups WHERE name = ?',
          ['Administratoren']
        );
        const adminGroupId = existingAdminGroup
          ? existingAdminGroup.id
          : (
              await db.run(
                'INSERT INTO user_groups (name, description, permissions_json) VALUES (?, ?, ?)',
                [
                  'Administratoren',
                  'Vollständige System-, Benutzer-, Gruppen-, Dokumenten- und Kalenderverwaltung.',
                  JSON.stringify(ALL_PERMISSIONS),
                ]
              )
            ).lastInsertRowid;
        await db.run(
          'INSERT OR IGNORE INTO user_group_members (group_id, user_id) VALUES (?, ?)',
          [adminGroupId, inserted.lastInsertRowid]
        );
      }

      const initialSettings: Array<[string, string]> = [
        ['ai_enabled', String(d.aiEnabled)],
        ['ai_auto_categorize', String(d.autoCategorize)],
        ['ai_auto_calendar', String(d.autoCalendar)],
        ['ocr_language', d.ocrLanguage],
      ];
      for (const [k, v] of initialSettings) {
        const exists = await db.get('SELECT key FROM app_settings WHERE key = ?', [k]);
        if (exists) {
          await db.run('UPDATE app_settings SET value = ? WHERE key = ?', [v, k]);
        } else {
          await db.run('INSERT INTO app_settings (key, value) VALUES (?, ?)', [k, v]);
        }
      }

      const token = await createSession(db, inserted.lastInsertRowid, false);
      const user = await loadAuthUser(db, inserted.lastInsertRowid);
      res.status(201).json({ token, user, dbStatus: getDatabasePublicStatus() });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Ersteinrichtung fehlgeschlagen.';
      res.status(400).json({ error: message });
    }
  });

  // Password Login (Username-based)
  app.post('/api/v1/auth/login', async (req, res) => {
    const localLoginPolicy = await getLocalLoginPolicy(db);
    if (!localLoginPolicy.enabled) {
      res.status(403).json({
        error:
          'Lokale Anmeldung ist deaktiviert. Bitte melden Sie sich per SSO an (Notfall-Reaktivierung über AUTH_LOCAL_LOGIN_ENABLED=true).',
      });
      return;
    }

    const schema = z.object({
      username: z.string().trim().min(1),
      password: z.string().min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Benutzername und Passwort erforderlich.' });
      return;
    }

    const row = await db.get<{
      id: number;
      password_hash: string;
      is_active: number;
      totp_enabled: number;
    }>('SELECT id, password_hash, is_active, totp_enabled FROM users WHERE LOWER(username) = LOWER(?)', [
      parsed.data.username.trim(),
    ]);

    if (!row || !row.is_active || !verifyPassword(parsed.data.password, row.password_hash)) {
      res.status(401).json({ error: 'Benutzername oder Passwort ungültig.' });
      return;
    }

    if (row.totp_enabled === 1) {
      const challengeToken = await createSession(db, row.id, true);
      res.json({ requires2fa: true, challengeToken });
      return;
    }

    await db.run(`UPDATE users SET last_login_at = datetime('now') WHERE id = ?`, [row.id]);
    const token = await createSession(db, row.id, false);
    const user = await loadAuthUser(db, row.id);
    res.json({ requires2fa: false, token, user });
  });

  // 2FA Verification Step
  app.post('/api/v1/auth/login/2fa', async (req, res) => {
    const localLoginPolicy = await getLocalLoginPolicy(db);
    if (!localLoginPolicy.enabled) {
      res.status(403).json({
        error:
          'Lokale Anmeldung ist deaktiviert. Bitte melden Sie sich per SSO an (Notfall-Reaktivierung über AUTH_LOCAL_LOGIN_ENABLED=true).',
      });
      return;
    }

    const schema = z.object({
      challengeToken: z.string().min(10),
      code: z.string().min(6).max(20),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Bitte 6-stelligen 2FA-Code oder Wiederherstellungscode eingeben.' });
      return;
    }

    const tokenHash = hashToken(parsed.data.challengeToken);
    const session = await db.get<{ id: number; user_id: number; pending_2fa: number; expires_at: string }>(
      'SELECT id, user_id, pending_2fa, expires_at FROM sessions WHERE token_hash = ?',
      [tokenHash]
    );
    if (!session || session.pending_2fa !== 1 || new Date(session.expires_at).getTime() < Date.now()) {
      res.status(401).json({ error: '2FA-Sitzung abgelaufen. Bitte erneut anmelden.' });
      return;
    }

    const userRow = await db.get<{
      id: number;
      totp_secret: string | null;
      totp_recovery_hashes: string;
    }>('SELECT id, totp_secret, totp_recovery_hashes FROM users WHERE id = ?', [session.user_id]);

    if (!userRow || !userRow.totp_secret) {
      res.status(400).json({ error: '2FA ist für dieses Konto nicht konfiguriert.' });
      return;
    }

    const codeInput = parsed.data.code.trim().toUpperCase();
    let verified = verifyTotpCode(userRow.totp_secret, codeInput);

    if (!verified) {
      // Check one-time recovery codes
      const hashes = JSON.parse(userRow.totp_recovery_hashes || '[]') as string[];
      const inputHash = hashToken(codeInput);
      const idx = hashes.indexOf(inputHash);
      if (idx !== -1) {
        verified = true;
        hashes.splice(idx, 1);
        await db.run('UPDATE users SET totp_recovery_hashes = ? WHERE id = ?', [
          JSON.stringify(hashes),
          userRow.id,
        ]);
      }
    }

    if (!verified) {
      res.status(401).json({ error: 'Ungültiger 2FA- oder Wiederherstellungscode.' });
      return;
    }

    await db.run('DELETE FROM sessions WHERE id = ?', [session.id]);
    await db.run(`UPDATE users SET last_login_at = datetime('now') WHERE id = ?`, [userRow.id]);
    const token = await createSession(db, userRow.id, false);
    const user = await loadAuthUser(db, userRow.id);
    res.json({ token, user });
  });

  app.post('/api/v1/auth/logout', requireAuth, async (req: AuthedRequest, res) => {
    let ssoLogout: OidcRpLogoutRequest | null = null;

    if (req.tokenHash && !req.isApiKey) {
      const sessionRow = await db.get<{
        user_id: number;
        sso_provider_id: number | null;
        sso_id_token_enc: string | null;
      }>(
        'SELECT user_id, sso_provider_id, sso_id_token_enc FROM sessions WHERE token_hash = ?',
        [req.tokenHash]
      );

      // Always terminate the local Archivium session first, regardless of IdP reachability
      await db.run('DELETE FROM sessions WHERE token_hash = ?', [req.tokenHash]);

      if (sessionRow?.sso_provider_id) {
        const provider = await db.get<SsoProviderRow>(
          'SELECT * FROM sso_providers WHERE id = ? AND enabled = 1',
          [sessionRow.sso_provider_id]
        );
        if (provider && provider.provider_type === 'oidc') {
          try {
            const discovery = await discoverOidcProvider(provider.issuer_url);
            if (discovery.end_session_endpoint) {
              const idTokenHint = sessionRow.sso_id_token_enc
                ? decryptSecret(
                    `session_id_token:${sessionRow.user_id}:${provider.id}`,
                    sessionRow.sso_id_token_enc
                  )
                : null;
              const settings = await getSettingMap(db);
              const appUrl = resolveEffectiveAppBaseUrl(req, settings);
              const postLogoutRedirectUri = `${appUrl}/`;
              ssoLogout = buildOidcLogoutRequest({
                providerName: provider.name,
                endSessionEndpoint: discovery.end_session_endpoint,
                clientId: provider.client_id,
                postLogoutRedirectUri,
                idTokenHint,
              });
            }
          } catch (err) {
            console.warn(
              `[sso] OIDC RP-Initiated Logout konnte für „${provider.name}“ nicht vorbereitet werden:`,
              err instanceof Error ? err.message : String(err)
            );
          }
        }
      }
    } else if (req.tokenHash) {
      await db.run('DELETE FROM sessions WHERE token_hash = ?', [req.tokenHash]);
    }

    res.json({ ok: true, ssoLogout });
  });

  app.get('/api/v1/auth/me', requireAuth, async (req: AuthedRequest, res) => {
    res.json({ user: req.user });
  });

  // =========================================================================
  // Self-Service Account Profile, Password Change & Personal API Keys
  // =========================================================================

  app.patch(
    '/api/v1/auth/profile',
    requireAuth,
    requireInteractiveSession,
    async (req: AuthedRequest, res) => {
      const schema = z.object({
        displayName: z.string().trim().min(2, 'Anzeigename muss mindestens 2 Zeichen lang sein.').max(120),
        email: z
          .union([z.string().trim().email('Bitte eine gültige E-Mail-Adresse eingeben.'), z.literal('')])
          .nullable()
          .optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Ungültige Profildaten.' });
        return;
      }

      const normalizedEmail =
        parsed.data.email && parsed.data.email.trim().length > 0
          ? parsed.data.email.trim().toLowerCase()
          : null;

      await db.run('UPDATE users SET display_name = ?, email = ? WHERE id = ?', [
        parsed.data.displayName,
        normalizedEmail,
        req.user!.id,
      ]);

      const updatedUser = await loadAuthUser(db, req.user!.id);
      res.json({ user: updatedUser });
    }
  );

  app.post(
    '/api/v1/auth/password',
    requireAuth,
    requireInteractiveSession,
    async (req: AuthedRequest, res) => {
      const schema = z.object({
        currentPassword: z.string().min(1, 'Aktuelles Passwort erforderlich.'),
        newPassword: z.string().min(8, 'Neues Passwort muss mindestens 8 Zeichen lang sein.').max(200),
        revokeOtherSessions: z.boolean().optional().default(true),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Ungültige Passwortdaten.' });
        return;
      }

      if (parsed.data.currentPassword === parsed.data.newPassword) {
        res.status(400).json({ error: 'Das neue Passwort muss sich vom aktuellen Passwort unterscheiden.' });
        return;
      }

      const row = await db.get<{ password_hash: string }>(
        'SELECT password_hash FROM users WHERE id = ?',
        [req.user!.id]
      );
      if (!row || !verifyPassword(parsed.data.currentPassword, row.password_hash)) {
        res.status(401).json({ error: 'Das aktuelle Passwort ist nicht korrekt.' });
        return;
      }

      const nextHash = hashPassword(parsed.data.newPassword);
      await db.run('UPDATE users SET password_hash = ? WHERE id = ?', [nextHash, req.user!.id]);

      if (parsed.data.revokeOtherSessions && req.tokenHash) {
        await db.run('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', [
          req.user!.id,
          req.tokenHash,
        ]);
      }

      res.json({ ok: true });
    }
  );

  app.get(
    '/api/v1/auth/api-keys',
    requireAuth,
    requireInteractiveSession,
    async (req: AuthedRequest, res) => {
      const rows = await db.query<{
        id: number;
        name: string;
        key_prefix: string;
        scopes_json: string;
        expires_at: string | null;
        last_used_at: string | null;
        created_at: string;
      }>(
        'SELECT id, name, key_prefix, scopes_json, expires_at, last_used_at, created_at FROM api_keys WHERE user_id = ? ORDER BY id DESC',
        [req.user!.id]
      );

      res.json({
        apiKeys: rows.map((r) => {
          let scopes: string[] = [];
          try {
            const parsed = JSON.parse(r.scopes_json || '[]');
            if (Array.isArray(parsed)) scopes = parsed.map(String);
          } catch {
            scopes = [];
          }
          return {
            id: r.id,
            name: r.name,
            key_prefix: r.key_prefix,
            scopes,
            expires_at: r.expires_at,
            last_used_at: r.last_used_at,
            created_at: r.created_at,
          };
        }),
      });
    }
  );

  app.post(
    '/api/v1/auth/api-keys',
    requireAuth,
    requireInteractiveSession,
    async (req: AuthedRequest, res) => {
      const schema = z.object({
        name: z.string().trim().min(2, 'Bitte einen Namen für den API-Key angeben.').max(120),
        scopes: z.array(z.string()).optional().default([]),
        expiresInDays: z.number().int().min(1).max(3650).nullable().optional().default(90),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Ungültige API-Key-Daten.' });
        return;
      }

      // Only allow scopes that the user actually possesses right now
      const userPermSet = new Set<string>(req.user!.permissions);
      const validScopes = Array.from(
        new Set(parsed.data.scopes.filter((s) => userPermSet.has(s)))
      );
      if (parsed.data.scopes.length > 0 && validScopes.length !== parsed.data.scopes.length) {
        res.status(403).json({
          error: 'Ein API-Key kann nur Berechtigungen erhalten, die Ihrem Benutzerkonto zustehen.',
        });
        return;
      }

      const { rawKey, prefix, keyHash } = generateApiKey();
      const expiresAt =
        parsed.data.expiresInDays !== null && parsed.data.expiresInDays !== undefined
          ? new Date(Date.now() + parsed.data.expiresInDays * 24 * 60 * 60 * 1000).toISOString()
          : null;

      const inserted = await db.run(
        `INSERT INTO api_keys (user_id, name, key_prefix, key_hash, scopes_json, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          req.user!.id,
          parsed.data.name,
          prefix,
          keyHash,
          JSON.stringify(validScopes),
          expiresAt,
        ]
      );

      res.status(201).json({
        apiKey: {
          id: inserted.lastInsertRowid,
          name: parsed.data.name,
          key_prefix: prefix,
          scopes: validScopes,
          expires_at: expiresAt,
          last_used_at: null,
          created_at: new Date().toISOString(),
        },
        rawKey,
      });
    }
  );

  app.delete(
    '/api/v1/auth/api-keys/:id',
    requireAuth,
    requireInteractiveSession,
    async (req: AuthedRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        res.status(400).json({ error: 'Ungültige API-Key-ID.' });
        return;
      }
      const deleted = await db.run('DELETE FROM api_keys WHERE id = ? AND user_id = ?', [
        id,
        req.user!.id,
      ]);
      if (deleted.changes === 0) {
        res.status(404).json({ error: 'API-Key nicht gefunden.' });
        return;
      }
      res.json({ ok: true });
    }
  );

  // =========================================================================
  // Per-User PDF Password List (encrypted at rest, max 10 per user)
  // =========================================================================

  app.get(
    '/api/v1/auth/pdf-passwords',
    requireAuth,
    requireInteractiveSession,
    async (req: AuthedRequest, res) => {
      const payload = await listUserPdfPasswords(db, req.user!.id);
      res.json(payload);
    }
  );

  app.post(
    '/api/v1/auth/pdf-passwords',
    requireAuth,
    requireInteractiveSession,
    async (req: AuthedRequest, res) => {
      const schema = z.object({
        label: z.string().max(80).optional().default(''),
        password: z.string().min(1).max(256),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Bitte ein gültiges PDF-Passwort (1–256 Zeichen) angeben.' });
        return;
      }
      try {
        const item = await addUserPdfPassword(db, req.user!.id, {
          label: parsed.data.label,
          password: parsed.data.password,
        });
        const list = await listUserPdfPasswords(db, req.user!.id);
        res.status(201).json({ item, ...list });
      } catch (err: unknown) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'PDF-Passwort konnte nicht gespeichert werden.',
        });
      }
    }
  );

  app.delete(
    '/api/v1/auth/pdf-passwords/:id',
    requireAuth,
    requireInteractiveSession,
    async (req: AuthedRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Ungültige PDF-Passwort-ID.' });
        return;
      }
      const deleted = await deleteUserPdfPassword(db, req.user!.id, id);
      if (!deleted) {
        res.status(404).json({ error: 'PDF-Passwort-Eintrag nicht gefunden.' });
        return;
      }
      const list = await listUserPdfPasswords(db, req.user!.id);
      res.json({ ok: true, ...list });
    }
  );

  // =========================================================================
  // 2FA (TOTP) Management
  // =========================================================================

  app.post('/api/v1/auth/2fa/setup', requireAuth, requireInteractiveSession, async (req: AuthedRequest, res) => {
    const secret = generateTotpSecret();
    const { otpauthUrl, qrDataUrl } = await buildTotpSetupPayload(req.user!.username, secret);
    await db.run('UPDATE users SET totp_secret = ? WHERE id = ?', [secret, req.user!.id]);
    res.json({ secret, otpauthUrl, qrDataUrl });
  });

  app.post('/api/v1/auth/2fa/enable', requireAuth, requireInteractiveSession, async (req: AuthedRequest, res) => {
    const schema = z.object({ code: z.string().min(6).max(10) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: '6-stelliger Bestätigungscode erforderlich.' });
      return;
    }
    const row = await db.get<{ totp_secret: string | null }>(
      'SELECT totp_secret FROM users WHERE id = ?',
      [req.user!.id]
    );
    if (!row?.totp_secret || !verifyTotpCode(row.totp_secret, parsed.data.code)) {
      res.status(400).json({ error: 'Der eingegebene TOTP-Code stimmt nicht überein.' });
      return;
    }

    const recovery = generateRecoveryCodes();
    await db.run(
      'UPDATE users SET totp_enabled = 1, totp_recovery_hashes = ? WHERE id = ?',
      [JSON.stringify(recovery.hashes), req.user!.id]
    );
    res.json({ enabled: true, recoveryCodes: recovery.plain });
  });

  app.post('/api/v1/auth/2fa/disable', requireAuth, requireInteractiveSession, async (req: AuthedRequest, res) => {
    const schema = z.object({ password: z.string().min(1) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Aktuelles Passwort zur Bestätigung erforderlich.' });
      return;
    }
    const row = await db.get<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE id = ?',
      [req.user!.id]
    );
    if (!row || !verifyPassword(parsed.data.password, row.password_hash)) {
      res.status(401).json({ error: 'Passwort nicht korrekt.' });
      return;
    }
    await db.run(
      `UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_recovery_hashes = '[]' WHERE id = ?`,
      [req.user!.id]
    );
    res.json({ enabled: false });
  });

  // =========================================================================
  // WebAuthn Passkeys
  // =========================================================================

  app.get('/api/v1/auth/passkeys', requireAuth, requireInteractiveSession, async (req: AuthedRequest, res) => {
    const rows = await db.query(
      'SELECT id, credential_id, device_name, sign_count, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at DESC',
      [req.user!.id]
    );
    res.json({ passkeys: rows });
  });

  app.post('/api/v1/auth/passkeys/register/options', requireAuth, requireInteractiveSession, async (req: AuthedRequest, res) => {
    const challenge = crypto.randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    await db.run(
      `INSERT INTO auth_challenges (challenge, user_id, kind, expires_at) VALUES (?, ?, 'passkey_register', ?)`,
      [challenge, req.user!.id, expiresAt]
    );
    res.json({
      challenge,
      rp: { name: 'Archivium DMS' },
      user: {
        id: Buffer.from(`archivium-user-${req.user!.id}`).toString('base64url'),
        name: req.user!.username,
        displayName: req.user!.display_name,
      },
    });
  });

  app.post('/api/v1/auth/passkeys/register/verify', requireAuth, requireInteractiveSession, async (req: AuthedRequest, res) => {
    const schema = z.object({
      challenge: z.string().min(10),
      credentialId: z.string().min(6).max(512),
      publicKey: z.string().min(10),
      deviceName: z.string().min(1).max(120),
      transports: z.array(z.string()).optional().default([]),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Ungültige Passkey-Registrierungsdaten.' });
      return;
    }

    const ch = await db.get<{ id: number; user_id: number; expires_at: string }>(
      `SELECT id, user_id, expires_at FROM auth_challenges
       WHERE challenge = ? AND kind = 'passkey_register' AND user_id = ?`,
      [parsed.data.challenge, req.user!.id]
    );
    if (!ch || new Date(ch.expires_at).getTime() < Date.now()) {
      res.status(400).json({ error: 'Passkey-Challenge abgelaufen oder ungültig.' });
      return;
    }
    await db.run('DELETE FROM auth_challenges WHERE id = ?', [ch.id]);

    await db.run(
      `INSERT INTO passkeys (user_id, credential_id, public_key, device_name, transports_json)
       VALUES (?, ?, ?, ?, ?)`,
      [
        req.user!.id,
        parsed.data.credentialId,
        parsed.data.publicKey,
        parsed.data.deviceName.trim(),
        JSON.stringify(parsed.data.transports),
      ]
    );

    const passkeys = await db.query(
      'SELECT id, credential_id, device_name, sign_count, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at DESC',
      [req.user!.id]
    );
    res.status(201).json({ passkeys });
  });

  app.delete('/api/v1/auth/passkeys/:id', requireAuth, requireInteractiveSession, async (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'Ungültige Passkey-ID.' });
      return;
    }
    await db.run('DELETE FROM passkeys WHERE id = ? AND user_id = ?', [id, req.user!.id]);
    res.json({ ok: true });
  });

  app.post('/api/v1/auth/passkeys/login/options', async (req, res) => {
    const localLoginPolicy = await getLocalLoginPolicy(db);
    if (!localLoginPolicy.enabled) {
      res.status(403).json({
        error:
          'Lokale Anmeldung (inkl. Passkeys) ist deaktiviert. Bitte melden Sie sich per SSO an (Notfall-Reaktivierung über AUTH_LOCAL_LOGIN_ENABLED=true).',
      });
      return;
    }

    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const challenge = crypto.randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();

    let allowCredentials: Array<{ id: string }> = [];
    if (username) {
      const rows = await db.query<{ credential_id: string }>(
        `SELECT p.credential_id
         FROM passkeys p
         INNER JOIN users u ON u.id = p.user_id
         WHERE LOWER(u.username) = LOWER(?) AND u.is_active = 1`,
        [username]
      );
      allowCredentials = rows.map((r) => ({ id: r.credential_id }));
    } else {
      const rows = await db.query<{ credential_id: string }>(
        'SELECT credential_id FROM passkeys LIMIT 20'
      );
      allowCredentials = rows.map((r) => ({ id: r.credential_id }));
    }

    await db.run(
      `INSERT INTO auth_challenges (challenge, kind, expires_at) VALUES (?, 'passkey_login', ?)`,
      [challenge, expiresAt]
    );
    res.json({ challenge, allowCredentials });
  });

  app.post('/api/v1/auth/passkeys/login/verify', async (req, res) => {
    const localLoginPolicy = await getLocalLoginPolicy(db);
    if (!localLoginPolicy.enabled) {
      res.status(403).json({
        error:
          'Lokale Anmeldung (inkl. Passkeys) ist deaktiviert. Bitte melden Sie sich per SSO an (Notfall-Reaktivierung über AUTH_LOCAL_LOGIN_ENABLED=true).',
      });
      return;
    }

    const schema = z.object({
      challenge: z.string().min(10),
      credentialId: z.string().min(6),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Ungültige Passkey-Anmeldedaten.' });
      return;
    }

    const ch = await db.get<{ id: number; expires_at: string }>(
      `SELECT id, expires_at FROM auth_challenges WHERE challenge = ? AND kind = 'passkey_login'`,
      [parsed.data.challenge]
    );
    if (!ch || new Date(ch.expires_at).getTime() < Date.now()) {
      res.status(401).json({ error: 'Anmelde-Challenge abgelaufen.' });
      return;
    }
    await db.run('DELETE FROM auth_challenges WHERE id = ?', [ch.id]);

    const pk = await db.get<{ id: number; user_id: number }>(
      'SELECT id, user_id FROM passkeys WHERE credential_id = ?',
      [parsed.data.credentialId]
    );
    if (!pk) {
      res.status(401).json({ error: 'Passkey nicht erkannt.' });
      return;
    }

    const user = await loadAuthUser(db, pk.user_id);
    if (!user) {
      res.status(401).json({ error: 'Benutzerkonto ist deaktiviert.' });
      return;
    }

    await db.run(
      `UPDATE passkeys SET sign_count = sign_count + 1, last_used_at = datetime('now') WHERE id = ?`,
      [pk.id]
    );
    await db.run(`UPDATE users SET last_login_at = datetime('now') WHERE id = ?`, [user.id]);
    const token = await createSession(db, user.id, false);
    res.json({ token, user });
  });

  // =========================================================================
  // SSO (OIDC / OAuth2 — inkl. Post-Quantum ML-DSA-65 & ML-DSA-87 / Pocket ID)
  // =========================================================================

  interface PendingOidcState {
    providerId: number;
    nonce: string;
    codeVerifier: string;
    redirectUri: string;
    expiresAt: number;
  }

  interface PendingSsoHandoff {
    sessionToken: string;
    userId: number;
    providerName: string;
    signingAlg: string;
    postQuantum: boolean;
    expiresAt: number;
  }

  const pendingOidcStates = new Map<string, PendingOidcState>();
  const pendingSsoHandoffs = new Map<string, PendingSsoHandoff>();

  function pruneExpiredOidcMaps(): void {
    const now = Date.now();
    for (const [k, v] of pendingOidcStates.entries()) {
      if (v.expiresAt <= now) pendingOidcStates.delete(k);
    }
    for (const [k, v] of pendingSsoHandoffs.entries()) {
      if (v.expiresAt <= now) pendingSsoHandoffs.delete(k);
    }
  }

  function resolveEffectiveAppBaseUrl(req: Request, settings: Record<string, string>): string {
    const effectiveAppUrl = resolveEffectiveAppSetting('APP_URL', settings).value;
    return (effectiveAppUrl || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
  }

  async function resolveUniqueSsoUsername(dbConn: DbAdapter, rawCandidate: string): Promise<string> {
    const cleanedBase = rawCandidate
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '.')
      .replace(/^[._-]+|[._-]+$/g, '')
      .slice(0, 48);
    const base = cleanedBase.length >= 3 ? cleanedBase : `sso.${crypto.randomBytes(3).toString('hex')}`;
    let candidate = base;
    for (let i = 0; i < 20; i++) {
      const existing = await dbConn.get<{ id: number }>(
        'SELECT id FROM users WHERE LOWER(username) = LOWER(?)',
        [candidate]
      );
      if (!existing) return candidate;
      candidate = `${base.slice(0, 42)}.${i + 2}`;
    }
    return `${base.slice(0, 38)}.${crypto.randomBytes(3).toString('hex')}`;
  }

  interface SsoProviderRow {
    id: number;
    name: string;
    provider_type: string;
    issuer_url: string;
    client_id: string;
    client_secret_enc?: string | null;
    scopes: string;
    group_claim: string;
    auto_provision: number;
    default_group_id: number | null;
    enabled: number;
    created_at?: string;
  }

  function formatSsoProviderForClient(
    provider: SsoProviderRow,
    globalSecretConfigured: boolean,
    globalSecretFromEnv: boolean
  ) {
    const { client_secret_enc, ...safeProvider } = provider;
    const rowSecret = inspectRowEncryptedSecret(`sso:provider:${provider.id}`, client_secret_enc);
    const storedInDb = Boolean(rowSecret.storedInDb);
    const hasRowSecret = Boolean(rowSecret.value);
    const fromEnv = !storedInDb && globalSecretFromEnv;
    return {
      ...safeProvider,
      has_client_secret: hasRowSecret || globalSecretConfigured,
      client_secret_from_env: fromEnv,
      client_secret_stored_in_db: storedInDb,
      client_secret_decryption_unavailable: rowSecret.decryptionUnavailable,
    };
  }

  async function resolveSsoClientSecretForProvider(
    provider: Pick<SsoProviderRow, 'id' | 'client_secret_enc'>
  ): Promise<{
    secret: string | null;
    decryptionUnavailable: boolean;
  }> {
    const rowSecret = inspectRowEncryptedSecret(
      `sso:provider:${provider.id}`,
      provider.client_secret_enc
    );
    if (rowSecret.value) {
      return { secret: rowSecret.value, decryptionUnavailable: false };
    }
    const envSecret = (process.env.SSO_CLIENT_SECRET || '').trim();
    if (envSecret) {
      return { secret: envSecret, decryptionUnavailable: false };
    }
    const globalDb = await getDbEncryptedAppSecret(db, 'SSO_CLIENT_SECRET');
    if (globalDb.value) {
      return { secret: globalDb.value, decryptionUnavailable: false };
    }
    return {
      secret: null,
      decryptionUnavailable: rowSecret.decryptionUnavailable || globalDb.decryptionUnavailable,
    };
  }

  app.get(
    '/api/v1/auth/sso/providers',
    requireAuth,
    requirePermission('settings.manage'),
    async (_req, res) => {
      const providers = await db.query<SsoProviderRow>('SELECT * FROM sso_providers ORDER BY id DESC');
      const envSecretSet = Boolean((process.env.SSO_CLIENT_SECRET || '').trim());
      const globalDbSecret = await getDbEncryptedAppSecret(db, 'SSO_CLIENT_SECRET');
      const globalConfigured = envSecretSet || Boolean(globalDbSecret.value);
      res.json({
        providers: providers.map((p) =>
          formatSsoProviderForClient(p, globalConfigured, envSecretSet)
        ),
        clientSecretConfigured: globalConfigured,
        clientSecretFromEnv: envSecretSet,
        secretVault: getSecretVaultStatus(),
        supportedAlgorithms: SUPPORTED_OIDC_ALGORITHMS,
        postQuantumAlgorithms: POST_QUANTUM_OIDC_ALGORITHMS,
      });
    }
  );

  app.post(
    '/api/v1/auth/sso/providers',
    requireAuth,
    requirePermission('settings.manage'),
    async (req: AuthedRequest, res) => {
      const schema = z.object({
        name: z.string().min(2).max(120),
        providerType: z.enum(['oidc', 'saml']).default('oidc'),
        issuerUrl: z.string().url(),
        clientId: z.string().min(2).max(200),
        clientSecret: z.string().max(1024).optional(),
        scopes: z.string().default('openid profile email'),
        groupClaim: z.string().default('groups'),
        autoProvision: z.boolean().default(true),
        defaultGroupId: z.number().int().nullable().optional().default(null),
        enabled: z.boolean().default(true),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Bitte alle SSO-Felder gültig ausfüllen.' });
        return;
      }
      try {
        assertSafeExternalUrl(parsed.data.issuerUrl);
      } catch (err: unknown) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Ungültige Issuer-URL.' });
        return;
      }

      const d = parsed.data;
      const inserted = await db.run(
        `INSERT INTO sso_providers
          (name, provider_type, issuer_url, client_id, client_secret_enc, scopes, group_claim, auto_provision, default_group_id, enabled)
         VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, ?)`,
        [
          d.name.trim(),
          d.providerType,
          d.issuerUrl.trim().replace(/\/+$/, ''),
          d.clientId.trim(),
          d.scopes.trim(),
          d.groupClaim.trim(),
          d.autoProvision ? 1 : 0,
          d.defaultGroupId ?? null,
          d.enabled ? 1 : 0,
        ]
      );
      if (d.clientSecret && d.clientSecret.trim().length > 0) {
        const encrypted = encryptSecret(
          `sso:provider:${inserted.lastInsertRowid}`,
          d.clientSecret.trim()
        );
        await db.run('UPDATE sso_providers SET client_secret_enc = ? WHERE id = ?', [
          encrypted,
          inserted.lastInsertRowid,
        ]);
      }
      const provider = await db.get<SsoProviderRow>('SELECT * FROM sso_providers WHERE id = ?', [
        inserted.lastInsertRowid,
      ]);
      const envSecretSet = Boolean((process.env.SSO_CLIENT_SECRET || '').trim());
      const globalDbSecret = await getDbEncryptedAppSecret(db, 'SSO_CLIENT_SECRET');
      const globalConfigured = envSecretSet || Boolean(globalDbSecret.value);
      res.status(201).json({
        provider: provider
          ? formatSsoProviderForClient(provider, globalConfigured, envSecretSet)
          : null,
      });
    }
  );

  app.patch(
    '/api/v1/auth/sso/providers/:id',
    requireAuth,
    requirePermission('settings.manage'),
    async (req: AuthedRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Ungültige Provider-ID.' });
        return;
      }
      const existing = await db.get<SsoProviderRow>('SELECT * FROM sso_providers WHERE id = ?', [id]);
      if (!existing) {
        res.status(404).json({ error: 'SSO-Anbieter nicht gefunden.' });
        return;
      }

      const schema = z.object({
        name: z.string().min(2).max(120).optional(),
        issuerUrl: z.string().url().optional(),
        clientId: z.string().min(2).max(200).optional(),
        clientSecret: z.string().max(1024).optional(),
        clearClientSecret: z.boolean().optional(),
        scopes: z.string().max(500).optional(),
        groupClaim: z.string().max(120).optional(),
        autoProvision: z.boolean().optional(),
        defaultGroupId: z.number().int().nullable().optional(),
        enabled: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Ungültige SSO-Anbieter-Einstellungen.' });
        return;
      }

      const d = parsed.data;
      if (d.enabled === false && existing.enabled === 1) {
        const localLoginPolicy = await getLocalLoginPolicy(db);
        if (!localLoginPolicy.enabled) {
          const otherActive = await db.get<{ count: number }>(
            'SELECT COUNT(*) as count FROM sso_providers WHERE enabled = 1 AND id <> ?',
            [id]
          );
          if ((otherActive?.count || 0) === 0) {
            res.status(400).json({
              error:
                'Der letzte aktive SSO-Anbieter kann nicht deaktiviert werden, solange der lokale Login ausgeschaltet ist.',
            });
            return;
          }
        }
      }

      let nextIssuer = existing.issuer_url;
      if (d.issuerUrl !== undefined) {
        try {
          assertSafeExternalUrl(d.issuerUrl);
          nextIssuer = d.issuerUrl.trim().replace(/\/+$/, '');
        } catch (err: unknown) {
          res.status(400).json({
            error: err instanceof Error ? err.message : 'Ungültige Issuer-URL.',
          });
          return;
        }
      }

      let nextEnc = existing.client_secret_enc || '';
      if (d.clearClientSecret) {
        nextEnc = '';
      } else if (d.clientSecret && d.clientSecret.trim().length > 0) {
        nextEnc = encryptSecret(`sso:provider:${id}`, d.clientSecret.trim());
      }

      await db.run(
        `UPDATE sso_providers
         SET name = ?, issuer_url = ?, client_id = ?, client_secret_enc = ?, scopes = ?,
             group_claim = ?, auto_provision = ?, default_group_id = ?, enabled = ?
         WHERE id = ?`,
        [
          d.name?.trim() ?? existing.name,
          nextIssuer,
          d.clientId?.trim() ?? existing.client_id,
          nextEnc,
          d.scopes?.trim() ?? existing.scopes,
          d.groupClaim?.trim() ?? existing.group_claim,
          d.autoProvision !== undefined ? (d.autoProvision ? 1 : 0) : existing.auto_provision,
          d.defaultGroupId !== undefined ? d.defaultGroupId : existing.default_group_id,
          d.enabled !== undefined ? (d.enabled ? 1 : 0) : existing.enabled,
          id,
        ]
      );

      const updated = await db.get<SsoProviderRow>('SELECT * FROM sso_providers WHERE id = ?', [id]);
      const envSecretSet = Boolean((process.env.SSO_CLIENT_SECRET || '').trim());
      const globalDbSecret = await getDbEncryptedAppSecret(db, 'SSO_CLIENT_SECRET');
      const globalConfigured = envSecretSet || Boolean(globalDbSecret.value);
      res.json({
        provider: updated
          ? formatSsoProviderForClient(updated, globalConfigured, envSecretSet)
          : null,
      });
    }
  );

  app.post(
    '/api/v1/auth/sso/providers/:id/test',
    requireAuth,
    requirePermission('settings.manage'),
    async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Ungültige Provider-ID.' });
        return;
      }
      const provider = await db.get<{
        id: number;
        name: string;
        provider_type: string;
        issuer_url: string;
      }>('SELECT id, name, provider_type, issuer_url FROM sso_providers WHERE id = ?', [id]);
      if (!provider) {
        res.status(404).json({ error: 'SSO-Anbieter nicht gefunden.' });
        return;
      }
      if (provider.provider_type !== 'oidc') {
        res.status(400).json({
          error: 'Die Discovery- & ML-DSA-Schlüsselprüfung wird für OpenID Connect (OIDC) unterstützt.',
        });
        return;
      }
      try {
        const report = await testOidcProviderConnection(provider.issuer_url);
        res.json(report);
      } catch (err: unknown) {
        res.status(502).json({
          error:
            err instanceof Error
              ? err.message
              : 'OIDC Discovery oder JWKS-Abruf ist fehlgeschlagen.',
        });
      }
    }
  );

  app.delete(
    '/api/v1/auth/sso/providers/:id',
    requireAuth,
    requirePermission('settings.manage'),
    async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        res.status(400).json({ error: 'Ungültige Provider-ID.' });
        return;
      }
      const localLoginPolicy = await getLocalLoginPolicy(db);
      if (!localLoginPolicy.enabled) {
        const otherActive = await db.get<{ count: number }>(
          'SELECT COUNT(*) as count FROM sso_providers WHERE enabled = 1 AND id <> ?',
          [id]
        );
        if ((otherActive?.count || 0) === 0) {
          res.status(400).json({
            error:
              'Der letzte aktive SSO-Anbieter kann nicht gelöscht werden, solange der lokale Login ausgeschaltet ist. Bitte aktivieren Sie zuerst wieder den lokalen Login.',
          });
          return;
        }
      }
      await db.run('DELETE FROM sso_providers WHERE id = ?', [id]);
      res.json({ ok: true });
    }
  );

  app.get('/api/v1/auth/sso/:id/authorize', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Ungültige SSO-ID.' });
      return;
    }
    const provider = await db.get<SsoProviderRow>(
      'SELECT * FROM sso_providers WHERE id = ? AND enabled = 1',
      [id]
    );
    if (!provider) {
      res.status(404).json({ error: 'SSO-Anbieter nicht gefunden oder deaktiviert.' });
      return;
    }
    if (provider.provider_type !== 'oidc') {
      res.status(400).json({ error: 'Aktuell wird nur der direkte OIDC-Anmeldefluss unterstützt.' });
      return;
    }

    let discovery;
    try {
      discovery = await discoverOidcProvider(provider.issuer_url);
    } catch (err: unknown) {
      res.status(502).json({
        error:
          err instanceof Error
            ? `OIDC Discovery für ${provider.name} fehlgeschlagen: ${err.message}`
            : 'OIDC Discovery fehlgeschlagen.',
      });
      return;
    }

    pruneExpiredOidcMaps();
    const state = crypto.randomBytes(24).toString('base64url');
    const nonce = crypto.randomBytes(24).toString('base64url');
    const { codeVerifier, codeChallenge } = generatePkcePair();
    const expiresAtMs = Date.now() + 10 * 60 * 1000;
    const expiresAtIso = new Date(expiresAtMs).toISOString();

    const settings = await getSettingMap(db);
    const appUrl = resolveEffectiveAppBaseUrl(req, settings);
    const callbackUrl = `${appUrl}/api/v1/auth/sso/${provider.id}/callback`;

    await db.run(
      `INSERT INTO auth_challenges (challenge, kind, expires_at) VALUES (?, 'sso_state', ?)`,
      [state, expiresAtIso]
    );
    pendingOidcStates.set(state, {
      providerId: provider.id,
      nonce,
      codeVerifier,
      redirectUri: callbackUrl,
      expiresAt: expiresAtMs,
    });

    const authUrl = new URL(discovery.authorization_endpoint);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', provider.client_id);
    authUrl.searchParams.set('scope', provider.scopes || 'openid profile email');
    authUrl.searchParams.set('redirect_uri', callbackUrl);
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('nonce', nonce);
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');

    const resolvedSecret = await resolveSsoClientSecretForProvider(provider);
    const advertisedAlgorithms = discovery.id_token_signing_alg_values_supported || [];
    res.json({
      providerName: provider.name,
      authorizationUrl: authUrl.toString(),
      callbackUrl,
      secretConfigured: Boolean(resolvedSecret.secret),
      advertisedAlgorithms,
      postQuantumSupported: advertisedAlgorithms.some((a) => isPostQuantumOidcAlgorithm(a)),
    });
  });

  app.get('/api/v1/auth/sso/:id/callback', async (req, res) => {
    const redirectWithSsoError = (msg: string): void => {
      res.redirect(`/?sso_error=${encodeURIComponent(msg.slice(0, 260))}`);
    };

    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      redirectWithSsoError('Ungültige SSO-Anbieter-ID.');
      return;
    }

    const providerErr = typeof req.query.error === 'string' ? req.query.error.trim() : '';
    if (providerErr) {
      const desc =
        typeof req.query.error_description === 'string' ? req.query.error_description.trim() : '';
      redirectWithSsoError(
        desc ? `SSO-Anmeldung abgebrochen: ${desc}` : `SSO-Anmeldung abgebrochen (${providerErr}).`
      );
      return;
    }

    const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
    const state = typeof req.query.state === 'string' ? req.query.state.trim() : '';
    if (!code || !state) {
      redirectWithSsoError('Ungültige SSO-Antwort: Autorisierungscode oder State fehlt.');
      return;
    }

    pruneExpiredOidcMaps();
    const pending = pendingOidcStates.get(state);
    pendingOidcStates.delete(state);

    const challengeRow = await db.get<{ id: number; expires_at: string }>(
      `SELECT id, expires_at FROM auth_challenges WHERE challenge = ? AND kind = 'sso_state'`,
      [state]
    );
    if (challengeRow) {
      await db.run('DELETE FROM auth_challenges WHERE id = ?', [challengeRow.id]);
    }

    if (
      !pending ||
      !challengeRow ||
      pending.providerId !== id ||
      pending.expiresAt <= Date.now() ||
      new Date(challengeRow.expires_at).getTime() <= Date.now()
    ) {
      redirectWithSsoError('Die SSO-Anmeldesitzung ist abgelaufen oder ungültig. Bitte erneut versuchen.');
      return;
    }

    const provider = await db.get<SsoProviderRow>(
      'SELECT * FROM sso_providers WHERE id = ? AND enabled = 1',
      [id]
    );
    if (!provider || provider.provider_type !== 'oidc') {
      redirectWithSsoError('Der konfigurierte SSO-Anbieter ist nicht verfügbar.');
      return;
    }

    const resolvedSecret = await resolveSsoClientSecretForProvider(provider);
    if (!resolvedSecret.secret && resolvedSecret.decryptionUnavailable) {
      redirectWithSsoError(
        'Das gespeicherte SSO-Client-Secret konnte nicht entschlüsselt werden. Bitte SECRETS_ENCRYPTION_KEY/STORAGE_ENCRYPTION_KEY prüfen oder neu speichern.'
      );
      return;
    }

    try {
      const discovery = await discoverOidcProvider(provider.issuer_url);
      const tokenRes = await exchangeOidcAuthorizationCode({
        tokenEndpoint: discovery.token_endpoint,
        clientId: provider.client_id,
        clientSecret: resolvedSecret.secret,
        code,
        redirectUri: pending.redirectUri,
        codeVerifier: pending.codeVerifier,
      });

      const verified = await verifyOidcIdToken({
        idToken: tokenRes.id_token,
        jwksUri: discovery.jwks_uri,
        expectedIssuer: discovery.issuer,
        expectedClientId: provider.client_id,
        expectedNonce: pending.nonce,
      });

      const claims: Record<string, unknown> = { ...verified.claims };
      if (discovery.userinfo_endpoint && tokenRes.access_token) {
        const userInfo = await fetchOidcUserInfo(discovery.userinfo_endpoint, tokenRes.access_token);
        if (userInfo && (!userInfo.sub || userInfo.sub === verified.claims.sub)) {
          for (const [k, v] of Object.entries(userInfo)) {
            if (k === 'sub' || k === 'iss' || k === 'aud' || k === 'nonce' || k === 'exp') continue;
            if (claims[k] === undefined && v !== undefined) {
              claims[k] = v;
            }
          }
        }
      }

      const sub = String(verified.claims.sub).trim();
      const rawEmail = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : null;
      const emailVerified = claims.email_verified === true;
      const preferredUsername =
        typeof claims.preferred_username === 'string' ? claims.preferred_username.trim() : '';
      const displayName =
        (typeof claims.name === 'string' && claims.name.trim()) ||
        [claims.given_name, claims.family_name]
          .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          .join(' ') ||
        preferredUsername ||
        rawEmail ||
        sub;

      // 1. Find existing user bound to (sso_provider_id, sso_subject)
      let userRow = await db.get<{ id: number; is_active: number }>(
        'SELECT id, is_active FROM users WHERE sso_provider_id = ? AND sso_subject = ?',
        [provider.id, sub]
      );

      // 2. Link existing local user by verified email if not yet linked
      if (!userRow && rawEmail && emailVerified) {
        const byEmail = await db.get<{ id: number; is_active: number; sso_provider_id: number | null }>(
          'SELECT id, is_active, sso_provider_id FROM users WHERE LOWER(email) = LOWER(?)',
          [rawEmail]
        );
        if (byEmail && (byEmail.sso_provider_id === null || byEmail.sso_provider_id === provider.id)) {
          await db.run(
            'UPDATE users SET sso_provider_id = ?, sso_subject = ? WHERE id = ?',
            [provider.id, sub, byEmail.id]
          );
          userRow = { id: byEmail.id, is_active: byEmail.is_active };
        }
      }

      // 3. Auto-provision new user if enabled on provider
      if (!userRow) {
        if (!provider.auto_provision) {
          redirectWithSsoError(
            'Kein zugeordnetes Archivium-Konto gefunden und automatische Kontoanlage (Auto-Provisioning) ist deaktiviert.'
          );
          return;
        }
        const username = await resolveUniqueSsoUsername(
          db,
          preferredUsername || (rawEmail ? rawEmail.split('@')[0] : sub)
        );
        const randomPasswordHash = hashPassword(crypto.randomBytes(32).toString('hex'));
        const defaultPerms = JSON.stringify(['documents.read', 'documents.write', 'calendar.read']);
        const inserted = await db.run(
          `INSERT INTO users
            (username, email, display_name, password_hash, permissions_json, totp_recovery_hashes, is_active, sso_provider_id, sso_subject)
           VALUES (?, ?, ?, ?, ?, '[]', 1, ?, ?)`,
          [
            username,
            rawEmail,
            displayName.slice(0, 120),
            randomPasswordHash,
            defaultPerms,
            provider.id,
            sub,
          ]
        );
        userRow = { id: inserted.lastInsertRowid, is_active: 1 };

        if (provider.default_group_id) {
          const grp = await db.get<{ id: number }>('SELECT id FROM user_groups WHERE id = ?', [
            provider.default_group_id,
          ]);
          if (grp) {
            await db
              .run('INSERT OR IGNORE INTO user_group_members (group_id, user_id) VALUES (?, ?)', [
                grp.id,
                userRow.id,
              ])
              .catch(() => {});
          }
        }
      }

      if (!userRow.is_active) {
        redirectWithSsoError('Ihr Archivium-Benutzerkonto ist deaktiviert.');
        return;
      }

      // Map matching groups from configured OIDC group_claim (non-destructive)
      const groupClaimName = (provider.group_claim || 'groups').trim();
      const rawGroups = groupClaimName ? claims[groupClaimName] : undefined;
      if (Array.isArray(rawGroups) && rawGroups.length > 0) {
        const groupNames = rawGroups
          .filter((g): g is string => typeof g === 'string' && g.trim().length > 0)
          .map((g) => g.trim().toLowerCase());
        if (groupNames.length > 0) {
          const allGroups = await db.query<{ id: number; name: string }>(
            'SELECT id, name FROM user_groups'
          );
          for (const g of allGroups) {
            if (groupNames.includes(g.name.trim().toLowerCase())) {
              await db
                .run('INSERT OR IGNORE INTO user_group_members (group_id, user_id) VALUES (?, ?)', [
                  g.id,
                  userRow.id,
                ])
                .catch(() => {});
            }
          }
        }
      }

      await db.run(`UPDATE users SET last_login_at = datetime('now') WHERE id = ?`, [userRow.id]);

      // Issue compact server-side session token (ID token is stored encrypted server-side for OIDC RP-Initiated Logout)
      const sessionToken = await createSession(db, userRow.id, false, {
        providerId: provider.id,
        idToken: tokenRes.id_token,
      });
      const handoffCode = crypto.randomBytes(24).toString('base64url');
      pendingSsoHandoffs.set(handoffCode, {
        sessionToken,
        userId: userRow.id,
        providerName: provider.name,
        signingAlg: verified.signingAlg,
        postQuantum: verified.postQuantum,
        expiresAt: Date.now() + 60 * 1000,
      });

      res.redirect(`/?sso_code=${encodeURIComponent(handoffCode)}`);
    } catch (err: unknown) {
      redirectWithSsoError(
        err instanceof Error ? err.message : 'OIDC-Anmeldung konnte nicht verifiziert werden.'
      );
    }
  });

  app.post('/api/v1/auth/sso/exchange', async (req, res) => {
    const schema = z.object({
      code: z.string().min(16).max(200),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Ungültiger SSO-Übergabecode.' });
      return;
    }

    pruneExpiredOidcMaps();
    const handoff = pendingSsoHandoffs.get(parsed.data.code);
    pendingSsoHandoffs.delete(parsed.data.code);
    if (!handoff || handoff.expiresAt <= Date.now()) {
      res.status(401).json({ error: 'Der SSO-Übergabecode ist abgelaufen oder bereits verwendet worden.' });
      return;
    }

    const user = await loadAuthUser(db, handoff.userId);
    if (!user) {
      res.status(403).json({ error: 'Benutzerkonto ist nicht aktiv.' });
      return;
    }

    res.json({
      token: handoff.sessionToken,
      user,
      sso: {
        providerName: handoff.providerName,
        signingAlg: handoff.signingAlg,
        postQuantum: handoff.postQuantum,
      },
    });
  });

  // =========================================================================
  // Documents, Upload, OCR Verification & ACL
  // =========================================================================

  app.get(
    '/api/v1/documents',
    requireAuth,
    requireAnyPermission(['documents.read', 'documents.read_all', 'documents.manage_all']),
    async (req: AuthedRequest, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const typeId = req.query.typeId ? Number(req.query.typeId) : null;
    const correspondentId = req.query.correspondentId ? Number(req.query.correspondentId) : null;
    const tagId = req.query.tagId ? Number(req.query.tagId) : null;
    const ocrStatus = typeof req.query.ocrStatus === 'string' ? req.query.ocrStatus : '';
    const readStatus = typeof req.query.readStatus === 'string' ? req.query.readStatus : '';
    const importSource = typeof req.query.importSource === 'string' ? req.query.importSource : '';

    const clauses: string[] = ['d.deleted_at IS NULL'];
    const params: unknown[] = [];

    if (q) {
      clauses.push(
        '(d.title LIKE ? OR d.archive_serial_number LIKE ? OR d.ocr_verified_text LIKE ? OR d.ocr_raw_text LIKE ? OR d.ai_summary LIKE ?)'
      );
      const pattern = `%${q}%`;
      params.push(pattern, pattern, pattern, pattern, pattern);
    }
    if (typeId && Number.isInteger(typeId)) {
      clauses.push('d.document_type_id = ?');
      params.push(typeId);
    }
    if (correspondentId && Number.isInteger(correspondentId)) {
      clauses.push('d.correspondent_id = ?');
      params.push(correspondentId);
    }
    if (
      ocrStatus &&
      ['pending', 'extracted', 'ai_verified', 'needs_review', 'password_required'].includes(ocrStatus)
    ) {
      clauses.push('d.ocr_status = ?');
      params.push(ocrStatus);
    }
    if (tagId && Number.isInteger(tagId)) {
      clauses.push('EXISTS (SELECT 1 FROM document_tags dt WHERE dt.document_id = d.id AND dt.tag_id = ?)');
      params.push(tagId);
    }
    if (readStatus === 'read') {
      clauses.push('EXISTS (SELECT 1 FROM document_reads dr WHERE dr.document_id = d.id AND dr.user_id = ?)');
      params.push(req.user!.id);
    } else if (readStatus === 'unread') {
      clauses.push('NOT EXISTS (SELECT 1 FROM document_reads dr WHERE dr.document_id = d.id AND dr.user_id = ?)');
      params.push(req.user!.id);
    }
    if (importSource === 'email_body') {
      clauses.push(
        "(d.ocr_verification_notes LIKE 'E-Mail als PDF gesichert%' OR d.ocr_raw_text LIKE '%--- E-Mail-Inhalt ---%')"
      );
    } else if (importSource === 'email_attachment') {
      clauses.push(
        "(d.ocr_verification_notes LIKE 'Importiert aus E-Mail-Postfach%' AND d.ocr_raw_text NOT LIKE '%--- E-Mail-Inhalt ---%')"
      );
    } else if (importSource === 'manual') {
      clauses.push(
        "(d.ocr_verification_notes NOT LIKE 'E-Mail als PDF gesichert%' AND d.ocr_verification_notes NOT LIKE 'Importiert aus E-Mail-Postfach%' AND d.ocr_raw_text NOT LIKE '%--- E-Mail-Inhalt ---%')"
      );
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await db.query<Record<string, unknown>>(
      `SELECT d.* FROM documents d ${where} ORDER BY d.created_at DESC, d.id DESC`,
      params
    );

    const allowed: Array<Record<string, unknown>> = [];
    for (const row of rows) {
      if (await canAccessDocument(db, req.user!, Number(row.id), 'read')) {
        allowed.push(row);
      }
    }

    const documents = await enrichDocuments(db, allowed, req.user!);
    res.json({ documents });
  });

  const parseDocumentUploadBody = (req: Request, res: Response, next: NextFunction): void => {
    void (async () => {
      const maxUploadMb = await getEffectiveMaxUploadMb(db);
      const maxUploadBytes = maxUploadMb * 1024 * 1024;
      const ct = (req.headers['content-type'] || '').toLowerCase();

      if (ct.includes('multipart/form-data')) {
        const dynamicUpload = createUploadMiddleware(maxUploadBytes);
        dynamicUpload(req, res, (err: unknown) => {
          if (err) {
            if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
              res
                .status(413)
                .json({ error: `Datei überschreitet das Maximum von ${maxUploadMb} MB.` });
              return;
            }
            if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_COUNT') {
              res.status(400).json({ error: 'Bitte genau eine Datei pro Anfrage senden.' });
              return;
            }
            res.status(400).json({
              error: err instanceof Error ? err.message : 'Ungültiger Datei-Upload.',
            });
            return;
          }
          next();
        });
        return;
      }

      if (ct.includes('application/json')) {
        const jsonLimitMb = Math.ceil(maxUploadMb * 1.4) + 2;
        const uploadJsonParser = express.json({ limit: `${jsonLimitMb}mb` });
        uploadJsonParser(req, res, (err: unknown) => {
          if (err) {
            res.status(400).json({
              error: `Ungültiger oder zu großer JSON-Payload (max. ${maxUploadMb} MB Datei).`,
            });
            return;
          }
          next();
        });
        return;
      }

      const uploadRawParser = express.raw({
        type: () => true,
        limit: maxUploadBytes,
      });
      uploadRawParser(req, res, (err: unknown) => {
        if (err) {
          const status =
            typeof err === 'object' &&
            err !== null &&
            'status' in err &&
            Number((err as { status?: unknown }).status) === 413
              ? 413
              : 400;
          res.status(status).json({
            error:
              status === 413
                ? `Datei überschreitet das Maximum von ${maxUploadMb} MB.`
                : 'Ungültiger Datei-Payload beim Upload.',
          });
          return;
        }
        next();
      });
    })().catch((err) => {
      next(err);
    });
  };

  const createDocumentUploadHandler =
    (options: { forceCallerAsOwner?: boolean; includeSimpleSummary?: boolean } = {}) =>
    async (req: AuthedRequest, res: Response): Promise<void> => {
      try {
        const rawBinaryBuffer =
          Buffer.isBuffer(req.body) && req.body.length > 0 ? req.body : null;
        const body = (
          !Buffer.isBuffer(req.body) && req.body && typeof req.body === 'object' ? req.body : {}
        ) as Record<string, unknown>;

        let uploadedFile: Express.Multer.File | null = req.file || null;
        if (!uploadedFile && Array.isArray(req.files) && req.files.length > 0) {
          uploadedFile = req.files[0];
        } else if (!uploadedFile && req.files && !Array.isArray(req.files)) {
          const filesMap = req.files as Record<string, Express.Multer.File[]>;
          uploadedFile =
            filesMap.file?.[0] ||
            filesMap.document?.[0] ||
            Object.values(filesMap)[0]?.[0] ||
            null;
        }

        const headerTitle =
          typeof req.headers['x-document-title'] === 'string'
            ? req.headers['x-document-title']
            : typeof req.headers['x-title'] === 'string'
              ? req.headers['x-title']
              : '';
        const queryTitle = typeof req.query.title === 'string' ? req.query.title : '';
        const titleInput = (
          typeof body.title === 'string' && body.title.trim()
            ? body.title
            : queryTitle || headerTitle
        )
          .trim()
          .slice(0, 300);

        const textContent = typeof body.textContent === 'string' ? body.textContent.trim() : '';
        const fileBase64Raw = typeof body.fileBase64 === 'string' ? body.fileBase64.trim() : '';

        const headerDate =
          typeof req.headers['x-document-date'] === 'string' ? req.headers['x-document-date'] : '';
        const queryDate = typeof req.query.documentDate === 'string' ? req.query.documentDate : '';
        const documentDateRaw = (
          typeof body.documentDate === 'string' && body.documentDate.trim()
            ? body.documentDate
            : queryDate || headerDate
        ).trim();
        const documentDate = /^\d{4}-\d{2}-\d{2}$/.test(documentDateRaw) ? documentDateRaw : null;

        const rawRunAi =
          body.runAi !== undefined
            ? body.runAi
            : req.query.runAi !== undefined
              ? req.query.runAi
              : req.headers['x-run-ai'];
        const runAi = rawRunAi !== 'false' && rawRunAi !== false && rawRunAi !== '0';

        const headerPdfPassword =
          typeof req.headers['x-pdf-password'] === 'string' ? req.headers['x-pdf-password'] : '';
        const oneTimePdfPassword =
          typeof body.pdfPassword === 'string' && body.pdfPassword.length > 0
            ? body.pdfPassword.slice(0, 256)
            : headerPdfPassword.length > 0
              ? headerPdfPassword.slice(0, 256)
              : null;

        if (!uploadedFile && !rawBinaryBuffer && !fileBase64Raw && !textContent) {
          res.status(400).json({
            error:
              'Bitte eine Datei senden (multipart/form-data, direkter Binär-Body z. B. application/pdf oder JSON fileBase64/textContent).',
          });
          return;
        }

        // Determine owner BEFORE PDF decryption so a user's personal password list
        // is ONLY auto-attempted for their own documents (never across users).
        let finalOwnerId = req.user!.id;
        const rawOwnerId =
          !options.forceCallerAsOwner && body.ownerId !== undefined && body.ownerId !== ''
            ? Number(body.ownerId)
            : null;
        if (
          rawOwnerId !== null &&
          Number.isInteger(rawOwnerId) &&
          rawOwnerId > 0 &&
          (hasPermission(req.user!, 'documents.assign') ||
            hasPermission(req.user!, 'documents.manage_all'))
        ) {
          const ownerRow = await db.get<{ id: number }>('SELECT id FROM users WHERE id = ?', [
            rawOwnerId,
          ]);
          if (ownerRow) {
            finalOwnerId = ownerRow.id;
          }
        }

        const asn = await generateNextAsn(db);
        let originalFilename = `${titleInput || asn}.txt`;
        let storedFilename: string | null = null;
        let mimeType = 'text/plain';
        let fileSize = Buffer.byteLength(textContent, 'utf8');
        let checksum = '';
        let fileBufferToStore: Buffer | null = null;
        let safeExt = '.bin';

        if (uploadedFile) {
          originalFilename = path
            .basename(uploadedFile.originalname || `${asn}.bin`)
            .replace(/[\r\n\0]/g, '')
            .slice(0, 240);
          const magicMime = detectMimeFromMagicBytes(uploadedFile.buffer);
          const uploadedMime = (uploadedFile.mimetype || '').toLowerCase().split(';')[0].trim();
          const isGenericUploadedMime =
            !uploadedMime ||
            uploadedMime === 'application/octet-stream' ||
            uploadedMime === 'application/zip' ||
            uploadedMime === 'application/x-zip-compressed';
          mimeType = !isGenericUploadedMime
            ? uploadedMime
            : magicMime || inferMimeFromFilename(originalFilename, uploadedMime || 'application/octet-stream');
          const ext = path.extname(originalFilename).toLowerCase();
          const fallbackExt = inferExtFromMime(mimeType);
          safeExt = ALLOWED_EXTENSIONS.has(ext)
            ? ext
            : ALLOWED_EXTENSIONS.has(fallbackExt)
              ? fallbackExt
              : '.bin';
          fileBufferToStore = uploadedFile.buffer;
        } else if (rawBinaryBuffer) {
          const maxUploadMb = await getEffectiveMaxUploadMb(db);
          const maxUploadBytes = maxUploadMb * 1024 * 1024;
          if (rawBinaryBuffer.length > maxUploadBytes) {
            res.status(413).json({ error: `Datei überschreitet das Maximum von ${maxUploadMb} MB.` });
            return;
          }
          const rawCt = (req.headers['content-type'] || '').toLowerCase().split(';')[0].trim();
          const hintedFilename = extractFilenameFromHeadersOrQuery(req);
          const magicMime = detectMimeFromMagicBytes(rawBinaryBuffer);
          const isGenericRawCt =
            !rawCt ||
            rawCt === 'application/octet-stream' ||
            rawCt === 'application/x-www-form-urlencoded' ||
            rawCt === 'application/zip' ||
            rawCt === 'application/x-zip-compressed';
          mimeType =
            magicMime ||
            (!isGenericRawCt
              ? rawCt
              : inferMimeFromFilename(hintedFilename, 'application/octet-stream'));
          const extFromHint = path.extname(hintedFilename).toLowerCase();
          const extFromMime = inferExtFromMime(mimeType);
          safeExt = ALLOWED_EXTENSIONS.has(extFromHint)
            ? extFromHint
            : ALLOWED_EXTENSIONS.has(extFromMime)
              ? extFromMime
              : '.bin';
          originalFilename =
            hintedFilename || `${titleInput || asn}${safeExt === '.bin' ? '.pdf' : safeExt}`;
          fileBufferToStore = rawBinaryBuffer;
        } else if (fileBase64Raw) {
        // Strip optional data URI prefix (e.g. data:application/pdf;base64,...)
        const dataUriMatch = /^data:([^;]+);base64,(.+)$/i.exec(fileBase64Raw);
        const rawB64 = dataUriMatch ? dataUriMatch[2] : fileBase64Raw;
        const cleanedB64 = rawB64.replace(/\s+/g, '');
        if (!cleanedB64 || !/^[A-Za-z0-9+/=]+$/.test(cleanedB64)) {
          res.status(400).json({ error: 'Ungültige Base64-Kodierung in fileBase64.' });
          return;
        }
        const buf = Buffer.from(cleanedB64, 'base64');
        if (buf.length === 0) {
          res.status(400).json({ error: 'Die übermittelte Base64-Datei ist leer.' });
          return;
        }
        const maxUploadMb = await getEffectiveMaxUploadMb(db);
        const maxUploadBytes = maxUploadMb * 1024 * 1024;
        if (buf.length > maxUploadBytes) {
          res.status(413).json({ error: `Datei überschreitet das Maximum von ${maxUploadMb} MB.` });
          return;
        }

        const magicMime = detectMimeFromMagicBytes(buf);
        const requestedName =
          typeof body.filename === 'string' && body.filename.trim()
            ? path.basename(body.filename.trim()).slice(0, 240)
            : `${titleInput || asn}${inferExtFromMime(magicMime || 'application/pdf') === '.bin' ? '.pdf' : inferExtFromMime(magicMime || 'application/pdf')}`;
        const ext = path.extname(requestedName).toLowerCase();
        const fallbackExt = magicMime ? inferExtFromMime(magicMime) : '.bin';
        safeExt = ALLOWED_EXTENSIONS.has(ext)
          ? ext
          : ALLOWED_EXTENSIONS.has(fallbackExt)
            ? fallbackExt
            : '.bin';
        originalFilename = requestedName;
        const requestedMime =
          typeof body.mimeType === 'string' && body.mimeType.trim()
            ? body.mimeType.trim().toLowerCase().split(';')[0].trim()
            : dataUriMatch?.[1]?.toLowerCase() || '';
        const isGenericReqMime =
          !requestedMime ||
          requestedMime === 'application/octet-stream' ||
          requestedMime === 'application/zip' ||
          requestedMime === 'application/x-zip-compressed';
        mimeType = !isGenericReqMime
          ? requestedMime
          : magicMime || inferMimeFromFilename(originalFilename, 'application/octet-stream');
        fileBufferToStore = buf;
      } else {
        checksum = crypto.createHash('sha256').update(textContent).digest('hex').slice(0, 16);
      }

      let pdfPasswordRequired = false;
      let pdfUnlockedBy: 'one_time' | 'password_list' | 'owner_stripped' | null = null;
      let initialVerificationNotes = '';

      if (fileBufferToStore && isPdfBuffer(fileBufferToStore, mimeType, originalFilename)) {
        mimeType = 'application/pdf';
        if (safeExt !== '.pdf') safeExt = '.pdf';
        const pdfResult = await processIncomingPdfBuffer(db, fileBufferToStore, {
          oneTimePassword: oneTimePdfPassword,
          autoTryUserId: finalOwnerId === req.user!.id ? req.user!.id : null,
        });

        if (pdfResult.status === 'invalid_password') {
          res.status(422).json({
            error:
              'Das eingegebene PDF-Passwort ist ungültig. Bitte prüfen Sie das Passwort oder laden Sie die Datei ohne Passwort hoch, um sie später zu entsperren.',
            code: 'PDF_INVALID_PASSWORD',
          });
          return;
        }

        if (pdfResult.status === 'unlocked') {
          fileBufferToStore = pdfResult.buffer;
          pdfUnlockedBy = pdfResult.method;
          if (pdfResult.method === 'one_time') {
            initialVerificationNotes =
              'PDF-Passwortschutz beim Upload einmalig entfernt (Passwort wurde nicht gespeichert).';
          } else if (pdfResult.method === 'password_list') {
            initialVerificationNotes = pdfResult.matchedLabel
              ? `PDF-Passwortschutz automatisch über persönliche Passwortliste („${pdfResult.matchedLabel}“) entfernt.`
              : 'PDF-Passwortschutz automatisch über persönliche Passwortliste entfernt.';
          } else {
            initialVerificationNotes = 'PDF-Eigentümerbeschränkungen beim Upload automatisch entfernt.';
          }
        } else if (pdfResult.status === 'password_required') {
          pdfPasswordRequired = true;
          initialVerificationNotes =
            'Dieses PDF ist passwortgeschützt. Öffnen Sie das Dokument, um das Passwort einmalig einzugeben oder Ihre persönliche Passwortliste anzuwenden.';
        }
      }

      if (fileBufferToStore) {
        storedFilename = `${crypto.randomUUID()}${safeExt}`;
        fileSize = fileBufferToStore.length;
        checksum = crypto.createHash('sha256').update(fileBufferToStore).digest('hex').slice(0, 16);
        try {
          await storeDocumentFile('uploads', storedFilename, fileBufferToStore);
        } catch (err: unknown) {
          res.status(502).json({
            error:
              err instanceof Error
                ? `Datei konnte nicht im konfigurierten Speicher abgelegt werden: ${err.message}`
                : 'Datei konnte nicht im konfigurierten Speicher abgelegt werden.',
          });
          return;
        }
      }

      const title = titleInput || path.parse(originalFilename).name || asn;

      // Optional taxonomy references (validated strictly against caller's visible taxonomy)
      const parsedTagIds: number[] = [];
      if (Array.isArray(body.tagIds)) {
        for (const item of body.tagIds) {
          const n = Number(item);
          if (Number.isInteger(n) && n > 0) parsedTagIds.push(n);
        }
      } else if (typeof body.tagIds === 'string' && body.tagIds.trim()) {
        const raw = body.tagIds.trim();
        try {
          const asJson = JSON.parse(raw);
          if (Array.isArray(asJson)) {
            for (const item of asJson) {
              const n = Number(item);
              if (Number.isInteger(n) && n > 0) parsedTagIds.push(n);
            }
          }
        } catch {
          for (const part of raw.split(',')) {
            const n = Number(part.trim());
            if (Number.isInteger(n) && n > 0) parsedTagIds.push(n);
          }
        }
      }

      const rawCorrProvided =
        body.correspondentId !== undefined && body.correspondentId !== null && body.correspondentId !== '';
      const rawTypeProvided =
        body.documentTypeId !== undefined && body.documentTypeId !== null && body.documentTypeId !== '';
      const visibleTax =
        rawCorrProvided || rawTypeProvided || parsedTagIds.length > 0
          ? await getVisibleTaxonomyIdSets(db, req.user!)
          : null;

      let correspondentId: number | null = null;
      if (rawCorrProvided) {
        const cid = Number(body.correspondentId);
        if (!Number.isInteger(cid) || cid <= 0 || !visibleTax?.correspondentIds.has(cid)) {
          if (storedFilename) await deleteDocumentFile('uploads', storedFilename).catch(() => {});
          res.status(400).json({ error: 'Der gewählte Absender ist ungültig oder nicht verfügbar.' });
          return;
        }
        correspondentId = cid;
      }

      let documentTypeId: number | null = null;
      if (rawTypeProvided) {
        const dtid = Number(body.documentTypeId);
        if (!Number.isInteger(dtid) || dtid <= 0 || !visibleTax?.documentTypeIds.has(dtid)) {
          if (storedFilename) await deleteDocumentFile('uploads', storedFilename).catch(() => {});
          res.status(400).json({ error: 'Der gewählte Dokumenttyp ist ungültig oder nicht verfügbar.' });
          return;
        }
        documentTypeId = dtid;
      }

      const uniqueTagIds = Array.from(new Set(parsedTagIds));
      for (const tid of uniqueTagIds) {
        if (!visibleTax?.tagIds.has(tid)) {
          if (storedFilename) await deleteDocumentFile('uploads', storedFilename).catch(() => {});
          res.status(400).json({ error: 'Mindestens ein ausgewähltes Schlagwort ist ungültig oder nicht verfügbar.' });
          return;
        }
      }

      const hasStoredFile = Boolean(storedFilename);
      const initialOcrStatus = pdfPasswordRequired
        ? 'password_required'
        : hasStoredFile
          ? 'pending'
          : 'extracted';
      const inserted = await db.run(
        `INSERT INTO documents (
          archive_serial_number, title, original_filename, stored_filename, mime_type,
          file_size, checksum, owner_id, correspondent_id, document_type_id, document_date,
          ocr_raw_text, ocr_verified_text, ocr_status, ocr_verification_notes, ocr_confidence, ai_summary
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, '')`,
        [
          asn,
          title,
          originalFilename,
          storedFilename,
          mimeType,
          fileSize,
          checksum,
          finalOwnerId,
          correspondentId,
          documentTypeId,
          documentDate,
          textContent,
          initialOcrStatus,
          initialVerificationNotes,
          hasStoredFile ? 0 : 100,
        ]
      );

      const docId = inserted.lastInsertRowid;

      if (uniqueTagIds.length > 0) {
        const insertTagSql =
          db.driver === 'mariadb'
            ? 'INSERT IGNORE INTO document_tags (document_id, tag_id) VALUES (?, ?)'
            : 'INSERT OR IGNORE INTO document_tags (document_id, tag_id) VALUES (?, ?)';
        for (const tid of uniqueTagIds) {
          await db.run(insertTagSql, [docId, tid]);
        }
      }

      const jobIds = pdfPasswordRequired
        ? []
        : await enqueueDocumentPipeline(db, docId, {
            hasFile: hasStoredFile,
            runAi,
          });

      const docRow = await db.get<Record<string, unknown>>('SELECT * FROM documents WHERE id = ?', [
        docId,
      ]);
      const [enriched] = docRow ? await enrichDocuments(db, [docRow], req.user!) : [];
      if (options.includeSimpleSummary) {
        res.status(201).json({
          ok: true,
          id: docId,
          asn,
          title,
          originalFilename,
          mimeType,
          fileSize,
          owner: {
            id: req.user!.id,
            username: req.user!.username,
            displayName: req.user!.display_name,
          },
          ocrStatus: initialOcrStatus,
          queuedJobs: jobIds,
          pdfPasswordRequired,
          pdfUnlockedBy,
          document: enriched,
        });
        return;
      }
      res.status(201).json({
        document: enriched,
        queuedJobs: jobIds,
        pdfPasswordRequired,
        pdfUnlockedBy,
      });
    } catch (err) {
      console.error('Upload error:', err);
      res.status(500).json({ error: 'Dokument konnte nicht gespeichert werden.' });
    }
  };

  const handleDocumentUpload = createDocumentUploadHandler();
  const handleSimpleIngestUpload = createDocumentUploadHandler({
    forceCallerAsOwner: true,
    includeSimpleSummary: true,
  });

  app.post(
    '/api/v1/documents',
    requireAuth,
    requireAnyPermission(['documents.write', 'documents.manage_all']),
    parseDocumentUploadBody,
    handleDocumentUpload
  );

  app.post(
    '/api/v1/documents/upload',
    requireAuth,
    requireAnyPermission(['documents.write', 'documents.manage_all']),
    parseDocumentUploadBody,
    handleDocumentUpload
  );

  // Simple HTTPS Document Ingest API — always assigns incoming documents to the authenticated user
  app.get('/api/v1/ingest/ping', requireAuth, async (req: AuthedRequest, res) => {
    const canUpload =
      hasPermission(req.user!, 'documents.write') ||
      hasPermission(req.user!, 'documents.manage_all');
    const maxUploadMb = await getEffectiveMaxUploadMb(db);
    res.json({
      ok: true,
      endpoint: '/api/v1/ingest',
      acceptedMethods: ['POST', 'PUT'],
      maxUploadMb,
      canUpload,
      user: {
        id: req.user!.id,
        username: req.user!.username,
        displayName: req.user!.display_name,
      },
    });
  });

  app.post(
    '/api/v1/ingest',
    requireAuth,
    requireAnyPermission(['documents.write', 'documents.manage_all']),
    parseDocumentUploadBody,
    handleSimpleIngestUpload
  );

  app.put(
    '/api/v1/ingest',
    requireAuth,
    requireAnyPermission(['documents.write', 'documents.manage_all']),
    parseDocumentUploadBody,
    handleSimpleIngestUpload
  );

  // Optional Vision-LLM refinement for mobile/tablet photo document scanner
  app.post(
    '/api/v1/documents/scan-detect',
    requireAuth,
    requireAnyPermission(['documents.write', 'documents.manage_all']),
    async (req: AuthedRequest, res) => {
      const schema = z.object({
        imageBase64: z.string().min(64).max(4_200_000),
        mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']).optional().default('image/jpeg'),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Ungültige Bilddaten für die KI-Scan-Erkennung.' });
        return;
      }

      const aiStatus = await getAiRuntimeStatus(db);
      if (!aiStatus.enabled) {
        res.status(400).json({
          error: 'KI-API ist nicht konfiguriert oder deaktiviert — es wird die lokale Kantenerkennung genutzt.',
        });
        return;
      }

      try {
        const result = await detectDocumentScanWithAi(
          db,
          parsed.data.imageBase64,
          parsed.data.mimeType
        );
        res.json(result);
      } catch (err: unknown) {
        res.status(422).json({
          error:
            err instanceof Error
              ? err.message
              : 'Vision-LLM-Erkennung fehlgeschlagen — lokale Kantenerkennung bleibt aktiv.',
        });
      }
    }
  );

  app.post(
    '/api/v1/documents/mark-all-read',
    requireAuth,
    requireAnyPermission(['documents.read', 'documents.read_all', 'documents.manage_all']),
    async (req: AuthedRequest, res) => {
      const schema = z.object({
        documentIds: z.array(z.number().int().positive()).max(5000).optional(),
      });
      const parsed = schema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Ungültige Dokument-ID-Liste.' });
        return;
      }

      const candidateIds: number[] = [];
      if (parsed.data.documentIds && parsed.data.documentIds.length > 0) {
        const uniqueIds = Array.from(new Set(parsed.data.documentIds));
        for (const docId of uniqueIds) {
          if (await canAccessDocument(db, req.user!, docId, 'read')) {
            candidateIds.push(docId);
          }
        }
      } else {
        const unreadRows = await db.query<{ id: number }>(
          `SELECT d.id FROM documents d
           WHERE d.deleted_at IS NULL
             AND NOT EXISTS (
               SELECT 1 FROM document_reads dr
               WHERE dr.document_id = d.id AND dr.user_id = ?
             )`,
          [req.user!.id]
        );
        for (const row of unreadRows) {
          const docId = Number(row.id);
          if (await canAccessDocument(db, req.user!, docId, 'read')) {
            candidateIds.push(docId);
          }
        }
      }

      const insertSql =
        db.driver === 'mariadb'
          ? 'INSERT IGNORE INTO document_reads (document_id, user_id) VALUES (?, ?)'
          : 'INSERT OR IGNORE INTO document_reads (document_id, user_id) VALUES (?, ?)';

      let markedCount = 0;
      for (const docId of candidateIds) {
        const result = await db.run(insertSql, [docId, req.user!.id]);
        if (result.changes > 0) markedCount += 1;
      }

      res.json({ ok: true, markedCount });
    }
  );

  app.get('/api/v1/documents/:id', requireAuth, async (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'Ungültige Dokument-ID.' });
      return;
    }
    if (!(await canAccessDocument(db, req.user!, id, 'read'))) {
      res.status(403).json({ error: 'Kein Lesezugriff auf dieses Dokument.' });
      return;
    }
    const row = await db.get<Record<string, unknown>>('SELECT * FROM documents WHERE id = ?', [id]);
    if (!row) {
      res.status(404).json({ error: 'Dokument nicht gefunden.' });
      return;
    }
    if (row.deleted_at && !(await canAccessDocument(db, req.user!, id, 'delete'))) {
      res.status(403).json({ error: 'Dokument befindet sich im Papierkorb.' });
      return;
    }
    const [document] = await enrichDocuments(db, [row], req.user!);
    const jobs = await db.query(
      'SELECT * FROM async_jobs WHERE document_id = ? ORDER BY id DESC LIMIT 15',
      [id]
    );
    const events = hasPermission(req.user!, 'calendar.read')
      ? await db.query(
          'SELECT * FROM calendar_events WHERE document_id = ? ORDER BY event_date ASC',
          [id]
        )
      : [];
    res.json({ document, jobs, events });
  });

  app.post('/api/v1/documents/:id/read', requireAuth, async (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Ungültige Dokument-ID.' });
      return;
    }
    if (!(await canAccessDocument(db, req.user!, id, 'read'))) {
      res.status(403).json({ error: 'Kein Lesezugriff auf dieses Dokument.' });
      return;
    }
    const schema = z.object({
      read: z.boolean().optional().default(true),
    });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Ungültiger Lesestatus.' });
      return;
    }

    const exists = await db.get<{ id: number }>(
      'SELECT id FROM documents WHERE id = ? AND deleted_at IS NULL',
      [id]
    );
    if (!exists) {
      res.status(404).json({ error: 'Dokument nicht gefunden.' });
      return;
    }

    if (parsed.data.read) {
      const insertSql =
        db.driver === 'mariadb'
          ? 'INSERT IGNORE INTO document_reads (document_id, user_id) VALUES (?, ?)'
          : 'INSERT OR IGNORE INTO document_reads (document_id, user_id) VALUES (?, ?)';
      await db.run(insertSql, [id, req.user!.id]);
      const readRow = await db.get<{ read_at: string }>(
        'SELECT read_at FROM document_reads WHERE document_id = ? AND user_id = ?',
        [id, req.user!.id]
      );
      res.json({ ok: true, id, is_read: true, read_at: readRow?.read_at ?? new Date().toISOString() });
    } else {
      await db.run('DELETE FROM document_reads WHERE document_id = ? AND user_id = ?', [
        id,
        req.user!.id,
      ]);
      res.json({ ok: true, id, is_read: false, read_at: null });
    }
  });

  app.post('/api/v1/documents/:id/unlock-pdf', requireAuth, async (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Ungültige Dokument-ID.' });
      return;
    }
    if (!(await canAccessDocument(db, req.user!, id, 'write'))) {
      res.status(403).json({ error: 'Keine Schreibberechtigung für dieses Dokument.' });
      return;
    }

    const schema = z.object({
      password: z.string().min(1).max(256).optional(),
      usePasswordList: z.boolean().optional().default(false),
      runAi: z.boolean().optional().default(true),
    });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Ungültige Anfrage zum Entsperren des PDFs.' });
      return;
    }

    const current = await db.get<Record<string, unknown>>('SELECT * FROM documents WHERE id = ?', [id]);
    if (!current) {
      res.status(404).json({ error: 'Dokument nicht gefunden.' });
      return;
    }
    if (current.deleted_at) {
      res.status(409).json({
        error: 'Dokument befindet sich im Papierkorb. Bitte zuerst wiederherstellen.',
      });
      return;
    }

    const oldStoredFilename = current.stored_filename ? String(current.stored_filename) : null;
    const oldArchiveFilename = current.archive_filename ? String(current.archive_filename) : null;
    if (!oldStoredFilename) {
      res.status(400).json({ error: 'Dieses Dokument besitzt keine gespeicherte PDF-Datei.' });
      return;
    }

    const fileBuf = await readDocumentFile('uploads', oldStoredFilename);
    if (!fileBuf) {
      res.status(404).json({ error: 'Originaldatei wurde im Speicher nicht gefunden.' });
      return;
    }

    if (
      !isPdfBuffer(
        fileBuf,
        String(current.mime_type || ''),
        String(current.original_filename || '')
      )
    ) {
      res.status(400).json({ error: 'Diese Funktion steht nur für PDF-Dokumente zur Verfügung.' });
      return;
    }

    const inspection = await inspectPdfProtection(fileBuf);
    let decryptedBuffer: Buffer | null = null;
    let unlockedMethod: 'one_time' | 'password_list' | 'owner_stripped' | 'already_plain' = 'one_time';
    let matchedLabel = '';

    if (inspection === 'plain') {
      unlockedMethod = 'already_plain';
      decryptedBuffer = fileBuf;
    } else if (inspection === 'owner_restricted') {
      const stripped = await decryptPdfBufferWithPassword(fileBuf, '');
      if (!stripped.ok) {
        res.status(422).json({ error: 'PDF-Schutz konnte nicht entfernt werden.' });
        return;
      }
      unlockedMethod = 'owner_stripped';
      decryptedBuffer = stripped.decryptedBuffer;
    } else if (inspection === 'password_required') {
      if (parsed.data.password) {
        const unlocked = await decryptPdfBufferWithPassword(fileBuf, parsed.data.password);
        if (!unlocked.ok) {
          res.status(422).json({ error: 'Das eingegebene PDF-Passwort ist ungültig.' });
          return;
        }
        unlockedMethod = 'one_time';
        decryptedBuffer = unlocked.decryptedBuffer;
      } else if (parsed.data.usePasswordList) {
        if (Number(current.owner_id) !== req.user!.id) {
          res.status(403).json({
            error:
              'Die persönliche PDF-Passwortliste kann nur auf eigene Dokumente angewendet werden. Für fremde Dokumente bitte das Passwort einmalig eingeben.',
          });
          return;
        }
        const listAttempt = await tryDecryptPdfWithUserPasswordList(db, req.user!.id, fileBuf);
        if (!listAttempt.ok) {
          res.status(422).json({
            error:
              listAttempt.triedCount === 0
                ? 'Ihre persönliche PDF-Passwortliste enthält noch keine Einträge. Bitte hinterlegen Sie Passwörter in den Benutzereinstellungen oder geben Sie das Passwort einmalig ein.'
                : 'Keines der hinterlegten Passwörter aus Ihrer persönlichen Passwortliste passt zu diesem PDF.',
          });
          return;
        }
        unlockedMethod = 'password_list';
        matchedLabel = listAttempt.matchedLabel;
        decryptedBuffer = listAttempt.decryptedBuffer;
      } else {
        res.status(400).json({
          error: 'Bitte ein einmaliges PDF-Passwort angeben oder die eigene Passwortliste verwenden.',
        });
        return;
      }
    } else {
      res.status(422).json({ error: 'Die PDF-Datei scheint beschädigt oder nicht lesbar zu sein.' });
      return;
    }

    const note =
      unlockedMethod === 'one_time'
        ? 'PDF-Passwortschutz einmalig entfernt (Passwort nicht gespeichert) — Neuindizierung gestartet.'
        : unlockedMethod === 'password_list'
          ? matchedLabel
            ? `PDF-Passwortschutz über persönliche Passwortliste („${matchedLabel}“) entfernt — Neuindizierung gestartet.`
            : 'PDF-Passwortschutz über persönliche Passwortliste entfernt — Neuindizierung gestartet.'
          : unlockedMethod === 'owner_stripped'
            ? 'PDF-Eigentümerbeschränkungen entfernt — Neuindizierung gestartet.'
            : 'PDF war nicht passwortgeschützt — Indizierung gestartet.';

    let nextStoredFilename = oldStoredFilename;
    if (unlockedMethod !== 'already_plain' && decryptedBuffer) {
      nextStoredFilename = `${crypto.randomUUID()}.pdf`;
      try {
        await storeDocumentFile('uploads', nextStoredFilename, decryptedBuffer);
      } catch (err: unknown) {
        res.status(502).json({
          error:
            err instanceof Error
              ? `Entschlüsselte Datei konnte nicht gespeichert werden: ${err.message}`
              : 'Entschlüsselte Datei konnte nicht gespeichert werden.',
        });
        return;
      }
    }

    const finalBuf = decryptedBuffer || fileBuf;
    const newChecksum = crypto.createHash('sha256').update(finalBuf).digest('hex').slice(0, 16);

    await db.run(
      `UPDATE documents
       SET stored_filename = ?,
           archive_filename = NULL,
           archive_size = 0,
           file_size = ?,
           checksum = ?,
           ocr_status = 'pending',
           ocr_confidence = 0,
           ocr_verification_notes = ?,
           updated_at = datetime('now')
       WHERE id = ?`,
      [nextStoredFilename, finalBuf.length, newChecksum, note, id]
    );

    if (nextStoredFilename !== oldStoredFilename) {
      await deleteDocumentFile('uploads', oldStoredFilename).catch(() => {});
    }
    if (oldArchiveFilename) {
      await removeArchivePdfFile(oldArchiveFilename).catch(() => {});
    }

    const jobIds = await enqueueDocumentPipeline(db, id, {
      hasFile: true,
      runAi: parsed.data.runAi,
    });

    const updatedRow = await db.get<Record<string, unknown>>('SELECT * FROM documents WHERE id = ?', [id]);
    const [enriched] = updatedRow ? await enrichDocuments(db, [updatedRow], req.user!) : [];
    const jobs = await db.query(
      'SELECT * FROM async_jobs WHERE document_id = ? ORDER BY id DESC LIMIT 15',
      [id]
    );
    res.json({
      document: enriched,
      jobs,
      queuedJobs: jobIds,
      unlockedMethod,
      matchedLabel: matchedLabel || null,
    });
  });

  app.patch('/api/v1/documents/:id', requireAuth, async (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'Ungültige Dokument-ID.' });
      return;
    }
    if (!(await canAccessDocument(db, req.user!, id, 'write'))) {
      res.status(403).json({ error: 'Keine Schreibberechtigung für dieses Dokument.' });
      return;
    }

    const schema = z.object({
      title: z.string().min(1).max(300).optional(),
      correspondentId: z.number().int().nullable().optional(),
      documentTypeId: z.number().int().nullable().optional(),
      documentDate: z.string().nullable().optional(),
      ownerId: z.number().int().nullable().optional(),
      ocrVerifiedText: z.string().optional(),
      ocrStatus: z
        .enum(['pending', 'extracted', 'ai_verified', 'needs_review', 'password_required'])
        .optional(),
      aiSummary: z.string().optional(),
      tagIds: z.array(z.number().int()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Ungültige Dokumentdaten.' });
      return;
    }

    const d = parsed.data;
    const current = await db.get<Record<string, unknown>>('SELECT * FROM documents WHERE id = ?', [id]);
    if (!current) {
      res.status(404).json({ error: 'Dokument nicht gefunden.' });
      return;
    }
    if (current.deleted_at) {
      res.status(409).json({
        error: 'Dokument befindet sich im Papierkorb. Bitte zuerst wiederherstellen.',
      });
      return;
    }

    const needsTaxonomyCheck =
      (d.correspondentId !== undefined && d.correspondentId !== null) ||
      (d.documentTypeId !== undefined && d.documentTypeId !== null) ||
      (d.tagIds !== undefined && d.tagIds.length > 0);
    if (needsTaxonomyCheck) {
      const visibleTax = await getVisibleTaxonomyIdSets(db, req.user!);
      const currentCorrId =
        current.correspondent_id !== null && current.correspondent_id !== undefined
          ? Number(current.correspondent_id)
          : null;
      const currentTypeId =
        current.document_type_id !== null && current.document_type_id !== undefined
          ? Number(current.document_type_id)
          : null;

      if (
        d.correspondentId !== undefined &&
        d.correspondentId !== null &&
        d.correspondentId !== currentCorrId &&
        !visibleTax.correspondentIds.has(d.correspondentId)
      ) {
        res.status(400).json({ error: 'Der gewählte Absender ist ungültig oder nicht verfügbar.' });
        return;
      }
      if (
        d.documentTypeId !== undefined &&
        d.documentTypeId !== null &&
        d.documentTypeId !== currentTypeId &&
        !visibleTax.documentTypeIds.has(d.documentTypeId)
      ) {
        res.status(400).json({ error: 'Der gewählte Dokumenttyp ist ungültig oder nicht verfügbar.' });
        return;
      }
      if (d.tagIds && d.tagIds.length > 0) {
        const existingTagRows = await db.query<{ tag_id: number }>(
          'SELECT tag_id FROM document_tags WHERE document_id = ?',
          [id]
        );
        const existingTagSet = new Set(existingTagRows.map((r) => Number(r.tag_id)));
        for (const tid of d.tagIds) {
          if (!visibleTax.tagIds.has(tid) && !existingTagSet.has(tid)) {
            res.status(400).json({
              error: 'Mindestens ein ausgewähltes Schlagwort ist ungültig oder nicht verfügbar.',
            });
            return;
          }
        }
      }
    }

    const nextOwnerId =
      d.ownerId !== undefined &&
      (hasPermission(req.user!, 'documents.assign') ||
        hasPermission(req.user!, 'documents.manage_all'))
        ? d.ownerId
        : current.owner_id;

    await db.run(
      `UPDATE documents SET
        title = ?,
        correspondent_id = ?,
        document_type_id = ?,
        document_date = ?,
        owner_id = ?,
        ocr_verified_text = ?,
        ocr_status = ?,
        ai_summary = ?,
        updated_at = datetime('now')
       WHERE id = ?`,
      [
        d.title ?? current.title,
        d.correspondentId !== undefined ? d.correspondentId : current.correspondent_id,
        d.documentTypeId !== undefined ? d.documentTypeId : current.document_type_id,
        d.documentDate !== undefined ? d.documentDate : current.document_date,
        nextOwnerId,
        d.ocrVerifiedText !== undefined ? d.ocrVerifiedText : current.ocr_verified_text,
        d.ocrStatus ?? current.ocr_status,
        d.aiSummary !== undefined ? d.aiSummary : current.ai_summary,
        id,
      ]
    );

    if (nextOwnerId !== current.owner_id) {
      await db.run('UPDATE calendar_events SET owner_id = ? WHERE document_id = ?', [
        nextOwnerId ?? null,
        id,
      ]);
    }

    if (d.tagIds) {
      await db.run('DELETE FROM document_tags WHERE document_id = ?', [id]);
      const insertTagSql =
        db.driver === 'mariadb'
          ? 'INSERT IGNORE INTO document_tags (document_id, tag_id) VALUES (?, ?)'
          : 'INSERT OR IGNORE INTO document_tags (document_id, tag_id) VALUES (?, ?)';
      for (const tid of Array.from(new Set(d.tagIds))) {
        await db.run(insertTagSql, [id, tid]);
      }
    }

    if (d.ocrVerifiedText !== undefined) {
      try {
        await generateSearchableArchivePdf(db, id);
      } catch (err) {
        console.warn(`Archiv-PDF-Aktualisierung nach manueller OCR-Bearbeitung fehlgeschlagen (#${id}):`, err);
      }
    }

    const updated = await db.get<Record<string, unknown>>('SELECT * FROM documents WHERE id = ?', [id]);
    const [document] = updated ? await enrichDocuments(db, [updated], req.user!) : [];
    res.json({ document });
  });

  app.delete('/api/v1/documents/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        res.status(400).json({ error: 'Ungültige Dokument-ID.' });
        return;
      }
      if (!(await canAccessDocument(db, req.user!, id, 'delete'))) {
        res.status(403).json({ error: 'Keine Berechtigung zum Löschen dieses Dokuments.' });
        return;
      }
      const row = await db.get<{ id: number; deleted_at: string | null }>(
        'SELECT id, deleted_at FROM documents WHERE id = ?',
        [id]
      );
      if (!row) {
        res.status(404).json({ error: 'Dokument nicht gefunden.' });
        return;
      }
      const retentionCfg = await loadEffectiveTrashRetentionConfig(db);
      if (row.deleted_at) {
        res.json({
          ok: true,
          trashed: true,
          alreadyTrashed: true,
          deleted_at: row.deleted_at,
          retentionDays: retentionCfg.retentionDays,
          expires_at: computeTrashExpiryIso(row.deleted_at, retentionCfg.retentionDays),
        });
        return;
      }
      const deletedAt = formatSqlUtcTimestamp(new Date());
      await db.run(
        'UPDATE documents SET deleted_at = ?, deleted_by = ?, updated_at = ? WHERE id = ?',
        [deletedAt, req.user!.id, deletedAt, id]
      );
      res.json({
        ok: true,
        trashed: true,
        deleted_at: deletedAt,
        retentionDays: retentionCfg.retentionDays,
        expires_at: computeTrashExpiryIso(deletedAt, retentionCfg.retentionDays),
      });
    } catch (err: unknown) {
      console.error('Move document to trash error:', err);
      res.status(500).json({ error: 'Dokument konnte nicht in den Papierkorb verschoben werden.' });
    }
  });

  // =========================================================================
  // Papierkorb (Trash): List, Restore, Permanent Delete & Empty
  // =========================================================================

  app.get(
    '/api/v1/trash',
    requireAuth,
    requireAnyPermission([
      'documents.read',
      'documents.read_all',
      'documents.delete',
      'documents.manage_all',
    ]),
    async (req: AuthedRequest, res) => {
      try {
        const rows = await db.query<Record<string, unknown>>(
          'SELECT d.* FROM documents d WHERE d.deleted_at IS NOT NULL ORDER BY d.deleted_at DESC, d.id DESC'
        );
        const allowed: Array<Record<string, unknown>> = [];
        let totalSizeBytes = 0;
        for (const row of rows) {
          if (await canAccessDocument(db, req.user!, Number(row.id), 'delete')) {
            allowed.push(row);
            totalSizeBytes +=
              Math.max(0, Number(row.file_size || 0)) +
              Math.max(0, Number(row.archive_size || 0));
          }
        }
        const retentionCfg = await loadEffectiveTrashRetentionConfig(db);
        const enriched = await enrichDocuments(db, allowed, req.user!);
        const documents = enriched.map((doc) => ({
          ...doc,
          expires_at: computeTrashExpiryIso(
            typeof doc.deleted_at === 'string' ? doc.deleted_at : null,
            retentionCfg.retentionDays
          ),
        }));
        res.json({
          documents,
          retentionDays: retentionCfg.retentionDays,
          retentionLockedByEnv: retentionCfg.lockedByEnv,
          totalSizeBytes,
        });
      } catch (err: unknown) {
        console.error('List trash error:', err);
        res.status(500).json({ error: 'Papierkorb konnte nicht geladen werden.' });
      }
    }
  );

  app.post('/api/v1/trash/:id/restore', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Ungültige Dokument-ID.' });
        return;
      }
      if (!(await canAccessDocument(db, req.user!, id, 'delete'))) {
        res.status(403).json({ error: 'Keine Berechtigung zum Wiederherstellen dieses Dokuments.' });
        return;
      }
      const row = await db.get<{ id: number; deleted_at: string | null }>(
        'SELECT id, deleted_at FROM documents WHERE id = ?',
        [id]
      );
      if (!row) {
        res.status(404).json({ error: 'Dokument nicht gefunden.' });
        return;
      }
      if (!row.deleted_at) {
        res.status(400).json({ error: 'Dokument befindet sich nicht im Papierkorb.' });
        return;
      }
      const nowSql = formatSqlUtcTimestamp(new Date());
      await db.run(
        'UPDATE documents SET deleted_at = NULL, deleted_by = NULL, updated_at = ? WHERE id = ?',
        [nowSql, id]
      );
      const restored = await db.get<Record<string, unknown>>(
        'SELECT * FROM documents WHERE id = ?',
        [id]
      );
      const [document] = restored ? await enrichDocuments(db, [restored], req.user!) : [];
      res.json({ ok: true, document });
    } catch (err: unknown) {
      console.error('Restore trash document error:', err);
      res.status(500).json({ error: 'Dokument konnte nicht wiederhergestellt werden.' });
    }
  });

  app.delete('/api/v1/trash/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Ungültige Dokument-ID.' });
        return;
      }
      if (!(await canAccessDocument(db, req.user!, id, 'delete'))) {
        res.status(403).json({
          error: 'Keine Berechtigung zum endgültigen Löschen dieses Dokuments.',
        });
        return;
      }
      const row = await db.get<{ id: number; deleted_at: string | null }>(
        'SELECT id, deleted_at FROM documents WHERE id = ?',
        [id]
      );
      if (!row) {
        res.status(404).json({ error: 'Dokument nicht gefunden.' });
        return;
      }
      if (!row.deleted_at) {
        res.status(400).json({
          error: 'Dokument muss zuerst in den Papierkorb verschoben werden.',
        });
        return;
      }
      const result = await permanentlyDeleteDocument(db, id);
      res.json({ ok: true, permanentlyDeleted: result.deleted, freedBytes: result.freedBytes });
    } catch (err: unknown) {
      console.error('Permanent delete trash document error:', err);
      res.status(500).json({ error: 'Dokument konnte nicht endgültig gelöscht werden.' });
    }
  });

  app.post('/api/v1/trash/empty', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const schema = z.object({
        ids: z.array(z.number().int().positive()).max(500).optional(),
      });
      const parsed = schema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Ungültige Anfrage zum Leeren des Papierkorbs.' });
        return;
      }

      const candidateRows = await db.query<{ id: number }>(
        'SELECT id FROM documents WHERE deleted_at IS NOT NULL ORDER BY deleted_at ASC'
      );
      const filterSet =
        parsed.data.ids && parsed.data.ids.length > 0 ? new Set(parsed.data.ids) : null;

      let deletedCount = 0;
      let freedBytes = 0;
      for (const row of candidateRows) {
        const docId = Number(row.id);
        if (filterSet && !filterSet.has(docId)) continue;
        if (!(await canAccessDocument(db, req.user!, docId, 'delete'))) continue;
        const result = await permanentlyDeleteDocument(db, docId);
        if (result.deleted) {
          deletedCount += 1;
          freedBytes += result.freedBytes;
        }
      }
      res.json({ ok: true, deletedCount, freedBytes });
    } catch (err: unknown) {
      console.error('Empty trash error:', err);
      res.status(500).json({ error: 'Papierkorb konnte nicht geleert werden.' });
    }
  });

  // =========================================================================
  // Duplikate (Duplicate Detection & Safe Bulk Cleanup to Trash)
  // =========================================================================

  type DuplicateMatchType = 'exact' | 'content';

  interface DuplicateGroupPayload {
    key: string;
    matchType: DuplicateMatchType;
    checksum: string | null;
    ownerId: number | null;
    ownerName: string | null;
    fileSize: number;
    duplicateCount: number;
    reclaimableBytes: number;
    documents: Array<Record<string, unknown>>;
  }

  function normalizeTextForDuplicateHash(raw: unknown): string {
    if (typeof raw !== 'string') return '';
    return raw
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  }

  function buildDuplicateGroups(
    enrichedDocs: Array<Record<string, unknown>>,
    options: { crossUser: boolean; includeContent: boolean }
  ): {
    groups: DuplicateGroupPayload[];
    summary: {
      totalGroups: number;
      exactGroupCount: number;
      contentGroupCount: number;
      exactDuplicateDocs: number;
      contentDuplicateDocs: number;
      deletableExactDuplicateDocs: number;
      reclaimableExactBytes: number;
    };
  } {
    const sortChrono = (a: Record<string, unknown>, b: Record<string, unknown>) => {
      const ca = String(a.created_at || '');
      const cb = String(b.created_at || '');
      if (ca !== cb) return ca.localeCompare(cb);
      return Number(a.id) - Number(b.id);
    };

    // 1. Exact file duplicates by SHA-256 checksum
    const exactBuckets = new Map<string, Array<Record<string, unknown>>>();
    for (const doc of enrichedDocs) {
      const checksum = typeof doc.checksum === 'string' ? doc.checksum.trim() : '';
      if (!checksum) continue;
      const ownerPart = options.crossUser
        ? 'all'
        : doc.owner_id != null
          ? String(doc.owner_id)
          : 'unassigned';
      const bucketKey = `exact:${ownerPart}:${checksum}`;
      const list = exactBuckets.get(bucketKey) || [];
      list.push(doc);
      exactBuckets.set(bucketKey, list);
    }

    const groups: DuplicateGroupPayload[] = [];
    let exactGroupCount = 0;
    let exactDuplicateDocs = 0;
    let deletableExactDuplicateDocs = 0;
    let reclaimableExactBytes = 0;

    for (const [key, list] of exactBuckets.entries()) {
      if (list.length < 2) continue;
      list.sort(sortChrono);
      exactGroupCount += 1;
      const surplus = list.slice(1);
      const groupReclaimBytes = surplus.reduce((sum, d) => sum + Number(d.file_size || 0), 0);
      exactDuplicateDocs += surplus.length;
      reclaimableExactBytes += groupReclaimBytes;
      for (const d of surplus) {
        const access = d.access as { canDelete?: boolean } | undefined;
        if (access?.canDelete) {
          deletableExactDuplicateDocs += 1;
        }
      }
      const first = list[0];
      groups.push({
        key,
        matchType: 'exact',
        checksum: typeof first.checksum === 'string' ? first.checksum : null,
        ownerId: options.crossUser ? null : first.owner_id != null ? Number(first.owner_id) : null,
        ownerName: options.crossUser
          ? null
          : typeof first.owner_name === 'string'
            ? first.owner_name
            : null,
        fileSize: Number(first.file_size || 0),
        duplicateCount: surplus.length,
        reclaimableBytes: groupReclaimBytes,
        documents: list,
      });
    }

    // 2. Content-identical duplicates (same normalized OCR text >= 120 chars, different file checksums)
    let contentGroupCount = 0;
    let contentDuplicateDocs = 0;
    if (options.includeContent) {
      const contentBuckets = new Map<string, Array<Record<string, unknown>>>();
      for (const doc of enrichedDocs) {
        const verified = normalizeTextForDuplicateHash(doc.ocr_verified_text);
        const raw = normalizeTextForDuplicateHash(doc.ocr_raw_text);
        const text = verified.length >= 120 ? verified : raw.length >= 120 ? raw : '';
        if (!text) continue;
        const textHash = crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
        const ownerPart = options.crossUser
          ? 'all'
          : doc.owner_id != null
            ? String(doc.owner_id)
            : 'unassigned';
        const bucketKey = `content:${ownerPart}:${textHash}`;
        const list = contentBuckets.get(bucketKey) || [];
        list.push(doc);
        contentBuckets.set(bucketKey, list);
      }

      for (const [key, list] of contentBuckets.entries()) {
        if (list.length < 2) continue;
        // Skip if all docs already share the exact same checksum (already listed under 'exact')
        const distinctChecksums = new Set(
          list.map((d) => (typeof d.checksum === 'string' ? d.checksum.trim() : '')).filter(Boolean)
        );
        if (distinctChecksums.size <= 1) continue;
        list.sort(sortChrono);
        contentGroupCount += 1;
        const surplus = list.slice(1);
        const groupReclaimBytes = surplus.reduce((sum, d) => sum + Number(d.file_size || 0), 0);
        contentDuplicateDocs += surplus.length;
        const first = list[0];
        groups.push({
          key,
          matchType: 'content',
          checksum: null,
          ownerId: options.crossUser ? null : first.owner_id != null ? Number(first.owner_id) : null,
          ownerName: options.crossUser
            ? null
            : typeof first.owner_name === 'string'
              ? first.owner_name
              : null,
          fileSize: Number(first.file_size || 0),
          duplicateCount: surplus.length,
          reclaimableBytes: groupReclaimBytes,
          documents: list,
        });
      }
    }

    groups.sort((a, b) => {
      if (a.matchType !== b.matchType) return a.matchType === 'exact' ? -1 : 1;
      if (b.duplicateCount !== a.duplicateCount) return b.duplicateCount - a.duplicateCount;
      const aLatest = String(a.documents[a.documents.length - 1]?.created_at || '');
      const bLatest = String(b.documents[b.documents.length - 1]?.created_at || '');
      return bLatest.localeCompare(aLatest);
    });

    return {
      groups,
      summary: {
        totalGroups: groups.length,
        exactGroupCount,
        contentGroupCount,
        exactDuplicateDocs,
        contentDuplicateDocs,
        deletableExactDuplicateDocs,
        reclaimableExactBytes,
      },
    };
  }

  app.get(
    '/api/v1/duplicates',
    requireAuth,
    requireAnyPermission(['documents.read', 'documents.read_all', 'documents.manage_all']),
    async (req: AuthedRequest, res) => {
      try {
        const canCrossUser =
          hasPermission(req.user!, 'documents.manage_all') ||
          hasPermission(req.user!, 'documents.read_all');
        const crossUser =
          canCrossUser && (req.query.crossUser === '1' || req.query.crossUser === 'true');
        const includeContent = req.query.includeContent !== '0' && req.query.includeContent !== 'false';

        const rows = await db.query<Record<string, unknown>>(
          'SELECT d.* FROM documents d WHERE d.deleted_at IS NULL ORDER BY d.created_at ASC, d.id ASC'
        );
        const allowed: Array<Record<string, unknown>> = [];
        for (const row of rows) {
          if (await canAccessDocument(db, req.user!, Number(row.id), 'read')) {
            allowed.push(row);
          }
        }
        const enriched = await enrichDocuments(db, allowed, req.user!);
        const { groups, summary } = buildDuplicateGroups(enriched, { crossUser, includeContent });
        const retentionCfg = await loadEffectiveTrashRetentionConfig(db);

        res.json({
          groups,
          summary,
          canCrossUser,
          retentionDays: retentionCfg.retentionDays,
        });
      } catch (err: unknown) {
        console.error('List duplicates error:', err);
        res.status(500).json({ error: 'Duplikate konnten nicht ermittelt werden.' });
      }
    }
  );

  app.post(
    '/api/v1/duplicates/delete-all',
    requireAuth,
    requireAnyPermission(['documents.delete', 'documents.manage_all']),
    async (req: AuthedRequest, res) => {
      try {
        const schema = z.object({
          keepStrategy: z.enum(['oldest', 'newest']).optional().default('oldest'),
          crossUser: z.boolean().optional().default(false),
          groupKeys: z.array(z.string().max(120)).max(1000).optional(),
        });
        const parsed = schema.safeParse(req.body ?? {});
        if (!parsed.success) {
          res.status(400).json({ error: 'Ungültige Anfrage zum Löschen von Duplikaten.' });
          return;
        }

        const canCrossUser = hasPermission(req.user!, 'documents.manage_all');
        const crossUser = canCrossUser && parsed.data.crossUser;
        const keepStrategy = parsed.data.keepStrategy;
        const keyFilter =
          parsed.data.groupKeys && parsed.data.groupKeys.length > 0
            ? new Set(parsed.data.groupKeys)
            : null;

        const rows = await db.query<Record<string, unknown>>(
          'SELECT d.* FROM documents d WHERE d.deleted_at IS NULL ORDER BY d.created_at ASC, d.id ASC'
        );
        const allowed: Array<Record<string, unknown>> = [];
        for (const row of rows) {
          if (await canAccessDocument(db, req.user!, Number(row.id), 'read')) {
            allowed.push(row);
          }
        }
        const enriched = await enrichDocuments(db, allowed, req.user!);
        // Bulk delete ONLY targets exact file-checksum duplicates for maximum safety
        const { groups } = buildDuplicateGroups(enriched, { crossUser, includeContent: false });

        const deletedAt = formatSqlUtcTimestamp(new Date());
        let trashedCount = 0;
        let skippedNoPermissionCount = 0;
        let keptCount = 0;
        let freedBytes = 0;

        for (const group of groups) {
          if (keyFilter && !keyFilter.has(group.key)) continue;
          if (group.documents.length < 2) continue;

          // Always preserve at least one original copy per group
          const keepIndex = keepStrategy === 'newest' ? group.documents.length - 1 : 0;
          keptCount += 1;

          for (let i = 0; i < group.documents.length; i += 1) {
            if (i === keepIndex) continue;
            const doc = group.documents[i];
            const docId = Number(doc.id);
            if (!(await canAccessDocument(db, req.user!, docId, 'delete'))) {
              skippedNoPermissionCount += 1;
              continue;
            }
            const updateRes = await db.run(
              'UPDATE documents SET deleted_at = ?, deleted_by = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
              [deletedAt, req.user!.id, deletedAt, docId]
            );
            if (updateRes.changes > 0) {
              trashedCount += 1;
              freedBytes += Number(doc.file_size || 0);
            }
          }
        }

        const retentionCfg = await loadEffectiveTrashRetentionConfig(db);
        res.json({
          ok: true,
          trashedCount,
          skippedNoPermissionCount,
          keptCount,
          freedBytes,
          retentionDays: retentionCfg.retentionDays,
        });
      } catch (err: unknown) {
        console.error('Bulk delete duplicates error:', err);
        res.status(500).json({ error: 'Duplikate konnten nicht gelöscht werden.' });
      }
    }
  );

  app.post('/api/v1/documents/:id/archive-pdf', requireAuth, async (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || !(await canAccessDocument(db, req.user!, id, 'write'))) {
      res.status(403).json({ error: 'Keine Berechtigung zum Erzeugen der Archiv-PDF.' });
      return;
    }
    const existingDoc = await db.get<{ deleted_at: string | null }>(
      'SELECT deleted_at FROM documents WHERE id = ?',
      [id]
    );
    if (!existingDoc) {
      res.status(404).json({ error: 'Dokument nicht gefunden.' });
      return;
    }
    if (existingDoc.deleted_at) {
      res.status(409).json({
        error: 'Dokument befindet sich im Papierkorb. Bitte zuerst wiederherstellen.',
      });
      return;
    }
    try {
      const generated = await generateSearchableArchivePdf(db, id);
      res.json({
        archive_filename: generated.archiveFilename,
        archive_size: generated.archiveSize,
        has_ocr_layer: generated.hasOcrLayer,
      });
    } catch (err: unknown) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Archiv-PDF konnte nicht erzeugt werden.',
      });
    }
  });

  app.get('/api/v1/documents/:id/file', requireAuth, async (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || !(await canAccessDocument(db, req.user!, id, 'download'))) {
      res.status(403).json({ error: 'Kein Lesezugriff auf diese Datei.' });
      return;
    }
    const row = await db.get<{
      stored_filename: string | null;
      archive_filename: string | null;
      original_filename: string;
      mime_type: string;
      ocr_verified_text: string;
      ocr_raw_text: string;
      deleted_at: string | null;
    }>(
      'SELECT stored_filename, archive_filename, original_filename, mime_type, ocr_verified_text, ocr_raw_text, deleted_at FROM documents WHERE id = ?',
      [id]
    );
    if (!row) {
      res.status(404).json({ error: 'Dokument nicht gefunden.' });
      return;
    }
    if (row.deleted_at && !(await canAccessDocument(db, req.user!, id, 'delete'))) {
      res.status(403).json({ error: 'Dokument befindet sich im Papierkorb.' });
      return;
    }

    const forceDownload = req.query.download === '1' || req.query.download === 'true';
    const variant = req.query.variant === 'archive' ? 'archive' : 'original';
    const safeBaseOriginal = path
      .basename(row.original_filename || `dokument-${id}`)
      .replace(/["\r\n\\]/g, '');

    const buildSafeContentDisposition = (disposition: 'inline' | 'attachment', filename: string): string => {
      const asciiFallback =
        filename
          .normalize('NFKD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[^\x20-\x7e]/g, '_')
          .replace(/["\\;\r\n]/g, '_')
          .trim() || `dokument-${id}.bin`;
      const encodedUtf8 = encodeURIComponent(filename).replace(
        /[!'()*]/g,
        (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
      );
      return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
    };

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');

    if (variant === 'archive') {
      try {
        let archiveBuf = row.archive_filename
          ? await readDocumentFile('archives', row.archive_filename)
          : null;
        if (!archiveBuf) {
          const generated = await generateSearchableArchivePdf(db, id);
          archiveBuf = generated.pdfBuffer;
        }
        const parsedName = path.parse(safeBaseOriginal);
        const archiveDownloadName = `${(parsedName.name || `dokument-${id}`).replace(/["\r\n\\]/g, '')}-archiv-ocr.pdf`;

        res.setHeader('X-Archivium-Has-File', '1');
        res.setHeader('X-Archivium-Variant', 'archive');
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader(
          'Content-Disposition',
          buildSafeContentDisposition(forceDownload ? 'attachment' : 'inline', archiveDownloadName)
        );
        res.send(archiveBuf);
        return;
      } catch (err: unknown) {
        res.status(500).json({
          error:
            err instanceof Error
              ? err.message
              : 'Durchsuchbare Archiv-PDF konnte nicht erstellt werden.',
        });
        return;
      }
    }

    res.setHeader('X-Archivium-Variant', 'original');

    if (row.stored_filename) {
      try {
        const originalBuf = await readDocumentFile('uploads', row.stored_filename);
        if (originalBuf) {
          const rawMime = (row.mime_type || '').split(';')[0].trim().toLowerCase();
          let resolvedMime =
            rawMime && rawMime !== 'application/octet-stream'
              ? rawMime
              : inferMimeFromFilename(row.original_filename, 'application/octet-stream');
          if (
            resolvedMime !== 'application/pdf' &&
            isPdfBuffer(originalBuf, resolvedMime, row.original_filename)
          ) {
            resolvedMime = 'application/pdf';
          }
          const allowInline = !forceDownload && SAFE_INLINE_PREVIEW_MIMES.has(resolvedMime);

          res.setHeader('X-Archivium-Has-File', '1');
          res.setHeader('Content-Type', allowInline ? resolvedMime : 'application/octet-stream');
          res.setHeader(
            'Content-Disposition',
            buildSafeContentDisposition(allowInline ? 'inline' : 'attachment', safeBaseOriginal)
          );
          res.send(originalBuf);
          return;
        }
      } catch (err: unknown) {
        res.status(502).json({
          error:
            err instanceof Error
              ? `Datei konnte nicht aus dem Speicher geladen/entschlüsselt werden: ${err.message}`
              : 'Datei konnte nicht aus dem Speicher geladen werden.',
        });
        return;
      }
    }

    res.setHeader('X-Archivium-Has-File', '0');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      buildSafeContentDisposition(forceDownload ? 'attachment' : 'inline', safeBaseOriginal)
    );
    res.send(row.ocr_verified_text || row.ocr_raw_text || '');
  });

  app.post('/api/v1/documents/:id/process', requireAuth, async (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || !(await canAccessDocument(db, req.user!, id, 'write'))) {
      res.status(403).json({ error: 'Keine Berechtigung zur Verarbeitung.' });
      return;
    }
    const existingDoc = await db.get<{ deleted_at: string | null }>(
      'SELECT deleted_at FROM documents WHERE id = ?',
      [id]
    );
    if (!existingDoc) {
      res.status(404).json({ error: 'Dokument nicht gefunden.' });
      return;
    }
    if (existingDoc.deleted_at) {
      res.status(409).json({
        error: 'Dokument befindet sich im Papierkorb. Bitte zuerst wiederherstellen.',
      });
      return;
    }
    const schema = z.object({
      jobs: z
        .array(
          z.enum(['ocr_extract', 'ai_ocr_extract', 'ai_categorize', 'ai_embed', 'ai_calendar_extract'])
        )
        .min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Ungültige Job-Auswahl.' });
      return;
    }

    const aiStatus = await getAiRuntimeStatus(db);
    const hasAiJob = parsed.data.jobs.some((j) => j.startsWith('ai_'));
    if (hasAiJob && !aiStatus.enabled) {
      res.status(400).json({ error: 'KI-Funktionen sind derzeit deaktiviert oder nicht konfiguriert.' });
      return;
    }

    const ids: number[] = [];
    for (const jt of parsed.data.jobs) {
      ids.push(await enqueueJob(db, id, jt as JobType));
    }
    res.status(202).json({ queuedJobs: ids });
  });

  app.put('/api/v1/documents/:id/permissions', requireAuth, async (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'Ungültige Dokument-ID.' });
      return;
    }
    const caps = await getDocumentCapabilities(db, req.user!, id);
    if (!caps.canShare) {
      res.status(403).json({
        error:
          'Keine Berechtigung zur Freigabe dieses Dokuments. Ein Administrator muss das Freigaberecht erteilen.',
      });
      return;
    }

    const schema = z.object({
      ownerId: z.number().int().nullable().optional(),
      permissions: z.array(
        z.object({
          principalType: z.enum(['user', 'group']),
          principalId: z.number().int().positive(),
          canRead: z.boolean().optional(),
          canWrite: z.boolean().optional(),
          canDelete: z.boolean().optional(),
          accessLevel: z.enum(['read', 'write', 'admin']).optional(),
        })
      ),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Ungültige Zugriffsregeln.' });
      return;
    }

    const currentDoc = await db.get<{ owner_id: number | null; deleted_at: string | null }>(
      'SELECT owner_id, deleted_at FROM documents WHERE id = ?',
      [id]
    );
    if (!currentDoc) {
      res.status(404).json({ error: 'Dokument nicht gefunden.' });
      return;
    }
    if (currentDoc.deleted_at) {
      res.status(409).json({
        error: 'Dokument befindet sich im Papierkorb. Bitte zuerst wiederherstellen.',
      });
      return;
    }

    // Only users with canChangeOwner (documents.manage_all or documents.assign) may reassign ownership
    if (
      parsed.data.ownerId !== undefined &&
      parsed.data.ownerId !== (currentDoc.owner_id ?? null)
    ) {
      if (!caps.canChangeOwner) {
        res.status(403).json({
          error: 'Sie dürfen den Dokument-Eigentümer nicht ändern, nur Freigaben verwalten.',
        });
        return;
      }
      if (parsed.data.ownerId !== null) {
        const ownerExists = await db.get<{ id: number }>('SELECT id FROM users WHERE id = ?', [
          parsed.data.ownerId,
        ]);
        if (!ownerExists) {
          res.status(400).json({ error: 'Ausgewählter Eigentümer existiert nicht.' });
          return;
        }
      }
      await db.run("UPDATE documents SET owner_id = ?, updated_at = datetime('now') WHERE id = ?", [
        parsed.data.ownerId,
        id,
      ]);
      await db.run('UPDATE calendar_events SET owner_id = ? WHERE document_id = ?', [
        parsed.data.ownerId ?? null,
        id,
      ]);
    }

    // Deduplicate & validate every principal and permission combination
    const deduped = new Map<
      string,
      {
        principalType: 'user' | 'group';
        principalId: number;
        canRead: boolean;
        canWrite: boolean;
        canDelete: boolean;
        accessLevel: 'read' | 'write' | 'admin';
      }
    >();

    for (const raw of parsed.data.permissions) {
      const canRead =
        raw.canRead !== undefined
          ? raw.canRead
          : raw.accessLevel
            ? true
            : false;
      const canWrite =
        raw.canWrite !== undefined
          ? raw.canWrite
          : raw.accessLevel === 'write' || raw.accessLevel === 'admin';
      const canDelete =
        raw.canDelete !== undefined ? raw.canDelete : raw.accessLevel === 'admin';

      if (!canRead && !canWrite && !canDelete) {
        res.status(400).json({
          error: 'Jede Freigabe muss mindestens eine Berechtigung (Lesen, Bearbeiten oder Löschen) enthalten.',
        });
        return;
      }

      if (raw.principalType === 'user') {
        const u = await db.get<{ id: number }>('SELECT id FROM users WHERE id = ?', [raw.principalId]);
        if (!u) {
          res.status(400).json({ error: `Benutzer #${raw.principalId} existiert nicht.` });
          return;
        }
      } else {
        const g = await db.get<{ id: number }>('SELECT id FROM user_groups WHERE id = ?', [
          raw.principalId,
        ]);
        if (!g) {
          res.status(400).json({ error: `Gruppe #${raw.principalId} existiert nicht.` });
          return;
        }
      }

      const accessLevel: 'read' | 'write' | 'admin' = canDelete
        ? 'admin'
        : canWrite
          ? 'write'
          : 'read';
      deduped.set(`${raw.principalType}:${raw.principalId}`, {
        principalType: raw.principalType,
        principalId: raw.principalId,
        canRead,
        canWrite,
        canDelete,
        accessLevel,
      });
    }

    await db.run('DELETE FROM document_permissions WHERE document_id = ?', [id]);
    for (const p of deduped.values()) {
      await db.run(
        `INSERT INTO document_permissions (
          document_id, principal_type, principal_id, access_level, can_read, can_write, can_delete
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          p.principalType,
          p.principalId,
          p.accessLevel,
          p.canRead ? 1 : 0,
          p.canWrite ? 1 : 0,
          p.canDelete ? 1 : 0,
        ]
      );
    }

    const updated = await db.get<Record<string, unknown>>('SELECT * FROM documents WHERE id = ?', [id]);
    const [document] = updated ? await enrichDocuments(db, [updated], req.user!) : [];
    res.json({ document });
  });

  // =========================================================================
  // AI Semantic + Hybrid Search
  // =========================================================================

  app.post(
    '/api/v1/search/semantic',
    requireAuth,
    requireAnyPermission(['documents.read', 'documents.read_all', 'documents.manage_all']),
    async (req: AuthedRequest, res) => {
    const schema = z.object({
      query: z.string().min(2).max(500),
      includeAiAnswer: z.boolean().optional().default(true),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Suchbegriff zu kurz.' });
      return;
    }

    const queryText = parsed.data.query.trim();
    const aiStatus = await getAiRuntimeStatus(db);

    const allDocs = await db.query<Record<string, unknown>>(
      'SELECT * FROM documents WHERE deleted_at IS NULL ORDER BY created_at DESC'
    );
    const accessible: Array<Record<string, unknown>> = [];
    for (const d of allDocs) {
      if (await canAccessDocument(db, req.user!, Number(d.id), 'read')) {
        accessible.push(d);
      }
    }

    let queryVector: number[] = [];
    let embeddingMode: 'semantic-hybrid' | 'lexical-fallback' = 'lexical-fallback';
    if (aiStatus.enabled) {
      try {
        queryVector = await generateEmbeddingWithAi(db, queryText);
        if (queryVector.length > 0) {
          embeddingMode = 'semantic-hybrid';
        }
      } catch (err) {
        console.warn('Query embedding failed, falling back to lexical scoring:', err);
      }
    }

    const tokens = queryText
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length >= 2);

    const scored = await Promise.all(
      accessible.map(async (doc) => {
        const corpus = `${doc.title} ${doc.ai_summary} ${doc.ocr_verified_text || doc.ocr_raw_text}`.toLowerCase();
        let lexicalHits = 0;
        for (const tok of tokens) {
          if (corpus.includes(tok)) lexicalHits++;
        }
        const lexicalScore = tokens.length > 0 ? lexicalHits / tokens.length : 0;

        let vectorScore = 0;
        if (queryVector.length > 0) {
          let docVec: number[] | null = null;
          if (typeof doc.embedding_json === 'string' && doc.embedding_json.startsWith('[')) {
            try {
              docVec = JSON.parse(doc.embedding_json) as number[];
            } catch {
              docVec = null;
            }
          } else if (aiStatus.enabled) {
            try {
              const generated = await generateEmbeddingWithAi(
                db,
                `${doc.title}\n${doc.ai_summary}\n${doc.ocr_verified_text || doc.ocr_raw_text}`
              );
              if (generated.length > 0) {
                docVec = generated;
                await db.run('UPDATE documents SET embedding_json = ? WHERE id = ?', [
                  JSON.stringify(generated),
                  doc.id,
                ]);
              }
            } catch {
              // ignore individual doc embedding error
            }
          }
          if (docVec && docVec.length === queryVector.length) {
            vectorScore = Math.max(0, cosineSimilarity(queryVector, docVec));
          }
        }

        const combined =
          queryVector.length > 0 ? vectorScore * 0.65 + lexicalScore * 0.35 : lexicalScore;
        return { doc, score: Number(combined.toFixed(4)), lexicalScore, vectorScore };
      })
    );

    const top = scored
      .filter((s) => s.score > 0.12)
      .sort((a, b) => b.score - a.score)
      .slice(0, 12);

    const enrichedTop = await enrichDocuments(
      db,
      top.map((t) => t.doc)
    );
    const results = enrichedTop.map((doc, i) => ({
      document: doc,
      score: top[i].score,
      vectorScore: Number(top[i].vectorScore.toFixed(3)),
      lexicalScore: Number(top[i].lexicalScore.toFixed(3)),
    }));

    let aiAnswer: string | null = null;
    let aiError: string | null = null;
    if (parsed.data.includeAiAnswer && aiStatus.enabled && results.length > 0) {
      try {
        aiAnswer = await answerSemanticQueryWithAi(
          db,
          queryText,
          results.slice(0, 5).map((r) => ({
            id: Number(r.document.id),
            asn: String(r.document.archive_serial_number),
            title: String(r.document.title),
            correspondent: (r.document.correspondent_name as string) || null,
            documentDate: (r.document.document_date as string) || null,
            excerpt: String(r.document.ocr_verified_text || r.document.ocr_raw_text || ''),
          }))
        );
      } catch (err: unknown) {
        aiError = err instanceof Error ? err.message : 'KI-Antwort konnte nicht erstellt werden.';
      }
    }

    res.json({
      mode: embeddingMode,
      aiAnswer,
      aiError,
      results,
    });
  });

  // =========================================================================
  // Calendar Events, ICS Export/Import, Live ICS Feed & External Calendar Sync
  // =========================================================================

  async function loadVisibleCalendarEvents(
    user: AuthUser,
    options?: {
      includeDismissed?: boolean;
      includeExternal?: boolean;
      includePending?: boolean;
      eventId?: number;
    }
  ): Promise<Array<Record<string, unknown>>> {
    const includeDismissed = options?.includeDismissed ?? true;
    const includeExternal = options?.includeExternal ?? true;
    const includePending = options?.includePending ?? true;

    const rows = await db.query<Record<string, unknown>>(
      `SELECT e.*,
              d.title as document_title,
              d.archive_serial_number as document_asn,
              s.color as sync_source_color
       FROM calendar_events e
       LEFT JOIN documents d ON d.id = e.document_id
       LEFT JOIN calendar_sync_sources s ON s.id = e.sync_source_id
       WHERE e.document_id IS NULL OR d.deleted_at IS NULL
       ORDER BY e.event_date ASC, e.event_time ASC`
    );

    const visible: Array<Record<string, unknown>> = [];
    for (const r of rows) {
      if (options?.eventId && Number(r.id) !== options.eventId) continue;
      if (!includeDismissed && r.status === 'dismissed') continue;
      if (!includePending && r.status === 'pending_review') continue;

      const isExternal = r.sync_source_id !== null && r.sync_source_id !== undefined;
      if (isExternal && !includeExternal) continue;

      if (isExternal) {
        // Externally synced calendars are strictly private to their owning user
        if (r.owner_id !== null && r.owner_id !== undefined && Number(r.owner_id) === user.id) {
          visible.push(r);
        }
        continue;
      }

      if (r.document_id !== null && r.document_id !== undefined) {
        // Document-linked calendar entries strictly require live read permission on that document.
        // Revoking document access (share, group membership, ownership, or documents.read) immediately hides the event.
        if (await canAccessDocument(db, user, Number(r.document_id), 'read')) {
          visible.push(r);
        }
      }
      // Local standalone entries without a linked document are never exposed (document-bound calendar only).
    }
    return visible;
  }

  function formatSyncSourceForClient(
    src: CalendarSyncSourceRow,
    globalDbCaldavPasswordSet = false
  ) {
    const { auth_password_enc: _enc, ...safeSrc } = src;
    const pw = hasCalendarSyncPassword(src, globalDbCaldavPasswordSet);
    return {
      ...safeSrc,
      enabled: Boolean(src.enabled),
      has_password: pw.hasPassword,
      password_from_env: pw.fromEnv,
      password_stored_in_db: pw.storedInDb,
      password_decryption_unavailable: pw.decryptionUnavailable,
    };
  }

  app.get(
    '/api/v1/calendar/events',
    requireAuth,
    requirePermission('calendar.read'),
    async (req: AuthedRequest, res) => {
      const visible = await loadVisibleCalendarEvents(req.user!);
      res.json({ events: visible });
    }
  );

  app.get(
    '/api/v1/calendar/export.ics',
    requireAuth,
    requirePermission('calendar.read'),
    async (req: AuthedRequest, res) => {
    const includeExternal = req.query.includeExternal === 'true';
    const includePending = req.query.includePending !== 'false';
    const rawEventId = req.query.eventId ? Number(req.query.eventId) : undefined;
    const eventId = rawEventId && Number.isInteger(rawEventId) ? rawEventId : undefined;

    const visible = await loadVisibleCalendarEvents(req.user!, {
      includeDismissed: false,
      includeExternal,
      includePending,
      eventId,
    });

    if (eventId && visible.length === 0) {
      res.status(404).json({ error: 'Termin nicht gefunden oder kein Zugriff.' });
      return;
    }

    const ics = generateIcsCalendar(
      visible as unknown as ExportableCalendarEvent[],
      eventId ? 'Archivium Termin' : 'Archivium Fristen & Termine'
    );
    const filename = eventId ? `archivium-termin-${eventId}.ics` : 'archivium-kalender.ics';
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(ics);
  });

  app.post(
    '/api/v1/calendar/import-ics',
    requireAuth,
    requirePermission('calendar.write'),
    async (req: AuthedRequest, res) => {
      const schema = z.object({
        icsContent: z.string().min(20).max(2 * 1024 * 1024),
        documentId: z.number().int().positive(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            'Bitte eine gültige .ics-Datei (max. 2 MB) und ein verknüpftes Dokument angeben.',
        });
        return;
      }

      if (!(await canAccessDocument(db, req.user!, parsed.data.documentId, 'read'))) {
        res.status(403).json({ error: 'Kein Lesezugriff auf das verknüpfte Dokument.' });
        return;
      }

      const events = parseIcsEvents(parsed.data.icsContent, 500);
      if (events.length === 0) {
        res.status(400).json({ error: 'Keine gültigen Termine (VEVENT) in der ICS-Datei gefunden.' });
        return;
      }

      let created = 0;
      let updated = 0;

      for (const ev of events) {
        const existing = await db.get<{ id: number }>(
          `SELECT id FROM calendar_events
           WHERE document_id = ? AND sync_source_id IS NULL AND external_uid = ?`,
          [parsed.data.documentId, ev.uid]
        );
        if (existing) {
          await db.run(
            `UPDATE calendar_events
             SET title = ?, description = ?, event_date = ?, event_time = ?, category = ?, status = ?
             WHERE id = ?`,
            [ev.title, ev.description, ev.eventDate, ev.eventTime, ev.category, ev.status, existing.id]
          );
          updated += 1;
        } else {
          await db.run(
            `INSERT INTO calendar_events
              (document_id, owner_id, title, description, event_date, event_time, category, ai_extracted, status, reminder_days, external_uid, sync_source_id, external_source_name)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 1, ?, NULL, NULL)`,
            [
              parsed.data.documentId,
              req.user!.id,
              ev.title,
              ev.description,
              ev.eventDate,
              ev.eventTime,
              ev.category,
              ev.status,
              ev.uid,
            ]
          );
          created += 1;
        }
      }

      res.json({
        ok: true,
        importedTotal: events.length,
        created,
        updated,
      });
    }
  );

  // --- Personal ICS Subscription Feed (Lokal -> Extern) ---

  app.get(
    '/api/v1/calendar/feed-settings',
    requireAuth,
    requirePermission('calendar.read'),
    async (req: AuthedRequest, res) => {
      const row = await db.get<{
        include_external: number;
        include_pending: number;
        created_at: string;
        last_accessed_at: string | null;
      }>(
        'SELECT include_external, include_pending, created_at, last_accessed_at FROM calendar_feed_tokens WHERE user_id = ?',
        [req.user!.id]
      );

      const settings = await getSettingMap(db);
      const configuredAppUrl = resolveEffectiveAppSetting('APP_URL', settings).value.replace(/\/+$/, '');

      res.json({
        active: Boolean(row),
        includeExternal: Boolean(row?.include_external),
        includePending: row ? Boolean(row.include_pending) : true,
        createdAt: row?.created_at || null,
        lastAccessedAt: row?.last_accessed_at || null,
        publicBaseUrl: configuredAppUrl || null,
      });
    }
  );

  app.post(
    '/api/v1/calendar/feed-token',
    requireAuth,
    requirePermission('calendar.read'),
    async (req: AuthedRequest, res) => {
    const schema = z.object({
      includeExternal: z.boolean().optional().default(false),
      includePending: z.boolean().optional().default(true),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Ungültige Feed-Einstellungen.' });
      return;
    }

    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashToken(token);
    const existing = await db.get<{ id: number }>(
      'SELECT id FROM calendar_feed_tokens WHERE user_id = ?',
      [req.user!.id]
    );

    if (existing) {
      await db.run(
        `UPDATE calendar_feed_tokens
         SET token_hash = ?, include_external = ?, include_pending = ?, created_at = ?, last_accessed_at = NULL
         WHERE user_id = ?`,
        [
          tokenHash,
          parsed.data.includeExternal ? 1 : 0,
          parsed.data.includePending ? 1 : 0,
          new Date().toISOString(),
          req.user!.id,
        ]
      );
    } else {
      await db.run(
        `INSERT INTO calendar_feed_tokens (user_id, token_hash, include_external, include_pending)
         VALUES (?, ?, ?, ?)`,
        [
          req.user!.id,
          tokenHash,
          parsed.data.includeExternal ? 1 : 0,
          parsed.data.includePending ? 1 : 0,
        ]
      );
    }

    const settings = await getSettingMap(db);
    const configuredAppUrl = resolveEffectiveAppSetting('APP_URL', settings).value.replace(/\/+$/, '');
    const feedPath = `/api/v1/calendar/feed/${token}.ics`;

    res.status(201).json({
      active: true,
      feedPath,
      publicBaseUrl: configuredAppUrl || null,
      includeExternal: parsed.data.includeExternal,
      includePending: parsed.data.includePending,
    });
  });

  app.patch(
    '/api/v1/calendar/feed-settings',
    requireAuth,
    requirePermission('calendar.read'),
    async (req: AuthedRequest, res) => {
      const schema = z.object({
        includeExternal: z.boolean().optional(),
        includePending: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Ungültige Feed-Optionen.' });
        return;
      }
      const existing = await db.get<{
        include_external: number;
        include_pending: number;
      }>(
        'SELECT include_external, include_pending FROM calendar_feed_tokens WHERE user_id = ?',
        [req.user!.id]
      );
      if (!existing) {
        res.status(404).json({ error: 'Kein aktiver ICS-Abo-Feed vorhanden.' });
        return;
      }
      const nextExternal =
        parsed.data.includeExternal !== undefined
          ? parsed.data.includeExternal
            ? 1
            : 0
          : existing.include_external;
      const nextPending =
        parsed.data.includePending !== undefined
          ? parsed.data.includePending
            ? 1
            : 0
          : existing.include_pending;

      await db.run(
        'UPDATE calendar_feed_tokens SET include_external = ?, include_pending = ? WHERE user_id = ?',
        [nextExternal, nextPending, req.user!.id]
      );

      res.json({
        active: true,
        includeExternal: Boolean(nextExternal),
        includePending: Boolean(nextPending),
      });
    }
  );

  app.delete(
    '/api/v1/calendar/feed-token',
    requireAuth,
    requirePermission('calendar.read'),
    async (req: AuthedRequest, res) => {
      await db.run('DELETE FROM calendar_feed_tokens WHERE user_id = ?', [req.user!.id]);
      res.json({ ok: true });
    }
  );

  // Public token-authenticated ICS subscription endpoint for Apple Calendar, Google Calendar, Outlook, Nextcloud, Thunderbird
  app.get('/api/v1/calendar/feed/:token.ics', async (req, res) => {
    const rawToken = String(req.params.token || '').trim();
    if (!/^[a-f0-9]{64}$/i.test(rawToken)) {
      res.status(404).type('text/plain').send('Not found');
      return;
    }
    const tokenHash = hashToken(rawToken);
    const feedRow = await db.get<{
      id: number;
      user_id: number;
      include_external: number;
      include_pending: number;
    }>(
      'SELECT id, user_id, include_external, include_pending FROM calendar_feed_tokens WHERE token_hash = ?',
      [tokenHash]
    );
    if (!feedRow) {
      res.status(404).type('text/plain').send('Not found');
      return;
    }

    const user = await loadAuthUser(db, feedRow.user_id);
    if (!user || !user.is_active || !hasPermission(user, 'calendar.read')) {
      res.status(404).type('text/plain').send('Not found');
      return;
    }

    await db.run('UPDATE calendar_feed_tokens SET last_accessed_at = ? WHERE id = ?', [
      new Date().toISOString(),
      feedRow.id,
    ]);

    const visible = await loadVisibleCalendarEvents(user, {
      includeDismissed: false,
      includeExternal: Boolean(feedRow.include_external),
      includePending: Boolean(feedRow.include_pending),
    });

    const ics = generateIcsCalendar(
      visible as unknown as ExportableCalendarEvent[],
      `Archivium (${user.display_name})`
    );
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', 'inline; filename="archivium-feed.ics"');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.send(ics);
  });

  // --- External Calendar Sync Sources (ICS/Webcal & CalDAV) ---

  app.get(
    '/api/v1/calendar/sync/sources',
    requireAuth,
    requirePermission('calendar.read'),
    async (req: AuthedRequest, res) => {
      const rows = await db.query<CalendarSyncSourceRow>(
        'SELECT * FROM calendar_sync_sources WHERE owner_id = ? ORDER BY id DESC',
        [req.user!.id]
      );
      const envCaldavConfigured = Boolean((process.env.CALDAV_PASSWORD || '').trim());
      const globalDbCaldav = await getDbEncryptedAppSecret(db, 'CALDAV_PASSWORD');
      const globalDbSet = Boolean(globalDbCaldav.value);
      res.json({
        sources: rows.map((r) => formatSyncSourceForClient(r, globalDbSet)),
        envCaldavConfigured,
        globalCaldavConfigured: envCaldavConfigured || globalDbSet,
        secretVault: getSecretVaultStatus(),
      });
    }
  );

  app.post(
    '/api/v1/calendar/sync/sources',
    requireAuth,
    requirePermission('calendar.write'),
    async (req: AuthedRequest, res) => {
      const schema = z.object({
        name: z.string().min(2).max(120),
        sourceType: z.enum(['ics_url', 'caldav']).default('ics_url'),
        url: z.string().min(8).max(1000),
        syncDirection: z.enum(['pull', 'push', 'bidirectional']).optional().default('pull'),
        authUsername: z.string().max(180).optional().default(''),
        authPassword: z.string().max(256).optional(),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().default('#4f46e5'),
        autoSyncMinutes: z.number().int().min(0).max(10080).optional().default(60),
        enabled: z.boolean().optional().default(true),
        syncNow: z.boolean().optional().default(true),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Bitte gültigen Namen und eine externe Kalender-URL angeben.' });
        return;
      }

      const d = parsed.data;
      let normalizedUrl: string;
      try {
        normalizedUrl = normalizeExternalCalendarUrl(d.url);
      } catch (err: unknown) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Ungültige externe Kalender-URL.',
        });
        return;
      }

      const effectiveDirection = d.sourceType === 'ics_url' ? 'pull' : d.syncDirection;

      const inserted = await db.run(
        `INSERT INTO calendar_sync_sources
          (owner_id, name, source_type, url, sync_direction, auth_username, auth_password_enc, color, auto_sync_minutes, enabled, last_sync_status, last_sync_message)
         VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?, 'idle', '')`,
        [
          req.user!.id,
          d.name.trim(),
          d.sourceType,
          normalizedUrl,
          effectiveDirection,
          d.authUsername.trim(),
          d.color,
          d.autoSyncMinutes,
          d.enabled ? 1 : 0,
        ]
      );

      const sourceId = inserted.lastInsertRowid;
      if (d.authPassword && d.authPassword.length > 0) {
        await saveCalendarSyncPassword(db, sourceId, d.authPassword);
      }

      let source = await db.get<CalendarSyncSourceRow>(
        'SELECT * FROM calendar_sync_sources WHERE id = ?',
        [sourceId]
      );
      if (!source) {
        res.status(500).json({ error: 'Kalenderquelle konnte nicht gespeichert werden.' });
        return;
      }

      let syncResult = null;
      let syncError: string | null = null;
      if (d.syncNow && d.enabled) {
        try {
          syncResult = await syncExternalCalendarSource(db, source, d.authPassword);
        } catch (err: unknown) {
          syncError = err instanceof Error ? err.message : 'Erste Synchronisation fehlgeschlagen.';
        }
        source = (await db.get<CalendarSyncSourceRow>(
          'SELECT * FROM calendar_sync_sources WHERE id = ?',
          [sourceId]
        )) || source;
      }

      const globalDbCaldav = await getDbEncryptedAppSecret(db, 'CALDAV_PASSWORD');
      res.status(201).json({
        source: formatSyncSourceForClient(source, Boolean(globalDbCaldav.value)),
        syncResult,
        syncError,
      });
    }
  );

  app.patch(
    '/api/v1/calendar/sync/sources/:id',
    requireAuth,
    requirePermission('calendar.write'),
    async (req: AuthedRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        res.status(400).json({ error: 'Ungültige Quellen-ID.' });
        return;
      }
      const existing = await db.get<CalendarSyncSourceRow>(
        'SELECT * FROM calendar_sync_sources WHERE id = ? AND owner_id = ?',
        [id, req.user!.id]
      );
      if (!existing) {
        res.status(404).json({ error: 'Externe Kalenderquelle nicht gefunden.' });
        return;
      }

      const schema = z.object({
        name: z.string().min(2).max(120).optional(),
        url: z.string().min(8).max(1000).optional(),
        syncDirection: z.enum(['pull', 'push', 'bidirectional']).optional(),
        authUsername: z.string().max(180).optional(),
        authPassword: z.string().max(256).optional(),
        clearPassword: z.boolean().optional(),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
        autoSyncMinutes: z.number().int().min(0).max(10080).optional(),
        enabled: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Ungültige Einstellungen für Kalenderquelle.' });
        return;
      }

      const d = parsed.data;
      let nextUrl = existing.url;
      if (d.url !== undefined) {
        try {
          nextUrl = normalizeExternalCalendarUrl(d.url);
        } catch (err: unknown) {
          res.status(400).json({
            error: err instanceof Error ? err.message : 'Ungültige externe Kalender-URL.',
          });
          return;
        }
      }

      const nextDirection =
        existing.source_type === 'ics_url' ? 'pull' : d.syncDirection ?? existing.sync_direction;

      await db.run(
        `UPDATE calendar_sync_sources
         SET name = ?, url = ?, sync_direction = ?, auth_username = ?, color = ?, auto_sync_minutes = ?, enabled = ?
         WHERE id = ? AND owner_id = ?`,
        [
          d.name?.trim() ?? existing.name,
          nextUrl,
          nextDirection,
          d.authUsername !== undefined ? d.authUsername.trim() : existing.auth_username,
          d.color ?? existing.color,
          d.autoSyncMinutes ?? existing.auto_sync_minutes,
          d.enabled !== undefined ? (d.enabled ? 1 : 0) : existing.enabled,
          id,
          req.user!.id,
        ]
      );

      if (d.clearPassword) {
        await clearSavedCalendarSyncPassword(db, id);
      } else if (d.authPassword && d.authPassword.length > 0) {
        await saveCalendarSyncPassword(db, id, d.authPassword);
      }

      const updated = await db.get<CalendarSyncSourceRow>(
        'SELECT * FROM calendar_sync_sources WHERE id = ?',
        [id]
      );
      const globalDbCaldav = await getDbEncryptedAppSecret(db, 'CALDAV_PASSWORD');
      res.json({
        source: updated ? formatSyncSourceForClient(updated, Boolean(globalDbCaldav.value)) : null,
      });
    }
  );

  app.delete(
    '/api/v1/calendar/sync/sources/:id',
    requireAuth,
    requirePermission('calendar.write'),
    async (req: AuthedRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        res.status(400).json({ error: 'Ungültige Quellen-ID.' });
        return;
      }
      const existing = await db.get<{ id: number }>(
        'SELECT id FROM calendar_sync_sources WHERE id = ? AND owner_id = ?',
        [id, req.user!.id]
      );
      if (!existing) {
        res.status(404).json({ error: 'Externe Kalenderquelle nicht gefunden.' });
        return;
      }
      clearRuntimeCalendarSyncPassword(id);
      await db.run('DELETE FROM calendar_events WHERE sync_source_id = ?', [id]);
      await db.run('DELETE FROM calendar_sync_sources WHERE id = ? AND owner_id = ?', [
        id,
        req.user!.id,
      ]);
      res.json({ ok: true });
    }
  );

  app.post(
    '/api/v1/calendar/sync/sources/:id/run',
    requireAuth,
    requirePermission('calendar.write'),
    async (req: AuthedRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        res.status(400).json({ error: 'Ungültige Quellen-ID.' });
        return;
      }
      let source = await db.get<CalendarSyncSourceRow>(
        'SELECT * FROM calendar_sync_sources WHERE id = ? AND owner_id = ?',
        [id, req.user!.id]
      );
      if (!source) {
        res.status(404).json({ error: 'Externe Kalenderquelle nicht gefunden.' });
        return;
      }

      const bodySchema = z.object({
        authPassword: z.string().max(256).optional(),
      });
      const parsedBody = bodySchema.safeParse(req.body || {});
      const runtimePw = parsedBody.success ? parsedBody.data.authPassword : undefined;
      if (runtimePw && runtimePw.length > 0) {
        await saveCalendarSyncPassword(db, id, runtimePw);
        source =
          (await db.get<CalendarSyncSourceRow>('SELECT * FROM calendar_sync_sources WHERE id = ?', [
            id,
          ])) || source;
      }

      const globalDbCaldav = await getDbEncryptedAppSecret(db, 'CALDAV_PASSWORD');
      const globalDbSet = Boolean(globalDbCaldav.value);
      try {
        const result = await syncExternalCalendarSource(db, source, runtimePw);
        const refreshed = await db.get<CalendarSyncSourceRow>(
          'SELECT * FROM calendar_sync_sources WHERE id = ?',
          [id]
        );
        res.json({
          ok: true,
          result,
          source: refreshed ? formatSyncSourceForClient(refreshed, globalDbSet) : null,
        });
      } catch (err: unknown) {
        const refreshed = await db.get<CalendarSyncSourceRow>(
          'SELECT * FROM calendar_sync_sources WHERE id = ?',
          [id]
        );
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Synchronisation fehlgeschlagen.',
          source: refreshed ? formatSyncSourceForClient(refreshed, globalDbSet) : null,
        });
      }
    }
  );

  app.post(
    '/api/v1/calendar/sync/run-all',
    requireAuth,
    requirePermission('calendar.write'),
    async (req: AuthedRequest, res) => {
      const sources = await db.query<CalendarSyncSourceRow>(
        'SELECT * FROM calendar_sync_sources WHERE owner_id = ? AND enabled = 1 ORDER BY id ASC',
        [req.user!.id]
      );
      const results = [];
      const errors: Array<{ sourceId: number; name: string; error: string }> = [];
      for (const src of sources) {
        try {
          const r = await syncExternalCalendarSource(db, src);
          results.push(r);
        } catch (err: unknown) {
          errors.push({
            sourceId: src.id,
            name: src.name,
            error: err instanceof Error ? err.message : 'Synchronisation fehlgeschlagen.',
          });
        }
      }
      const updatedSources = await db.query<CalendarSyncSourceRow>(
        'SELECT * FROM calendar_sync_sources WHERE owner_id = ? ORDER BY id DESC',
        [req.user!.id]
      );
      const globalDbCaldav = await getDbEncryptedAppSecret(db, 'CALDAV_PASSWORD');
      const globalDbSet = Boolean(globalDbCaldav.value);
      res.json({
        ok: errors.length === 0,
        results,
        errors,
        sources: updatedSources.map((s) => formatSyncSourceForClient(s, globalDbSet)),
      });
    }
  );

  app.post(
    '/api/v1/calendar/events',
    requireAuth,
    requirePermission('calendar.write'),
    async (req: AuthedRequest, res) => {
      const schema = z.object({
        title: z.string().min(2).max(200),
        description: z.string().max(1500).optional().default(''),
        eventDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        eventTime: z.string().max(10).nullable().optional(),
        category: z.string().max(60).optional().default('Termin'),
        documentId: z.number().int().positive(),
        reminderDays: z.number().int().min(0).max(90).optional().default(3),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            'Jeder Kalendereintrag muss mit einem Dokument verknüpft sein (Titel, Datum und Dokument sind Pflichtfelder).',
        });
        return;
      }
      const d = parsed.data;
      if (!(await canAccessDocument(db, req.user!, d.documentId, 'read'))) {
        res.status(403).json({ error: 'Kein Lesezugriff auf das verknüpfte Dokument.' });
        return;
      }
      const cleanCategory = d.category.trim() || 'Termin';
      const existingCat = await db.get<{ name: string }>(
        'SELECT name FROM calendar_categories WHERE LOWER(name) = LOWER(?)',
        [cleanCategory]
      );
      const finalCategory = existingCat?.name ?? cleanCategory;
      if (!existingCat) {
        try {
          await db.run(
            'INSERT INTO calendar_categories (name, color, description) VALUES (?, ?, ?)',
            [finalCategory, '#0f766e', '']
          );
        } catch {
          // ignore duplicate race
        }
      }
      const inserted = await db.run(
        `INSERT INTO calendar_events
          (document_id, owner_id, title, description, event_date, event_time, category, ai_extracted, status, reminder_days)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'confirmed', ?)`,
        [
          d.documentId,
          req.user!.id,
          d.title.trim(),
          d.description.trim(),
          d.eventDate,
          d.eventTime || null,
          finalCategory,
          d.reminderDays,
        ]
      );
      const event = await db.get(
        `SELECT e.*, d.title as document_title, d.archive_serial_number as document_asn
         FROM calendar_events e
         LEFT JOIN documents d ON d.id = e.document_id
         WHERE e.id = ?`,
        [inserted.lastInsertRowid]
      );
      res.status(201).json({ event });
    }
  );

  app.patch(
    '/api/v1/calendar/events/:id',
    requireAuth,
    requirePermission('calendar.write'),
    async (req: AuthedRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        res.status(400).json({ error: 'Ungültige Termin-ID.' });
        return;
      }
      const current = await db.get<Record<string, unknown>>(
        'SELECT * FROM calendar_events WHERE id = ?',
        [id]
      );
      if (!current) {
        res.status(404).json({ error: 'Termin nicht gefunden.' });
        return;
      }
      const hasDocLink = current.document_id !== null && current.document_id !== undefined;
      if (hasDocLink) {
        const canReadDoc = await canAccessDocument(db, req.user!, Number(current.document_id), 'read');
        if (!canReadDoc) {
          res.status(403).json({ error: 'Kein Lesezugriff auf das verknüpfte Dokument.' });
          return;
        }
        const canEditDoc = await canAccessDocument(db, req.user!, Number(current.document_id), 'write');
        const isEventOwner =
          current.owner_id !== null &&
          current.owner_id !== undefined &&
          Number(current.owner_id) === req.user!.id;
        if (!hasPermission(req.user!, 'documents.manage_all') && !canEditDoc && !isEventOwner) {
          res.status(403).json({ error: 'Keine Berechtigung für diesen Termin.' });
          return;
        }
      } else {
        const isEventOwner =
          current.owner_id !== null &&
          current.owner_id !== undefined &&
          Number(current.owner_id) === req.user!.id;
        if (!hasPermission(req.user!, 'documents.manage_all') && !isEventOwner) {
          res.status(403).json({ error: 'Keine Berechtigung für diesen Termin.' });
          return;
        }
      }

      const schema = z.object({
        title: z.string().min(2).max(200).optional(),
        description: z.string().max(1500).optional(),
        eventDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        eventTime: z.string().max(10).nullable().optional(),
        category: z.string().min(1).max(60).optional(),
        documentId: z.number().int().positive().optional(),
        status: z.enum(['pending_review', 'confirmed', 'dismissed']).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Ungültige Terminänderungen.' });
        return;
      }
      const d = parsed.data;
      let nextDocumentId = current.document_id;
      if (d.documentId !== undefined && d.documentId !== Number(current.document_id)) {
        if (!(await canAccessDocument(db, req.user!, d.documentId, 'read'))) {
          res.status(403).json({ error: 'Kein Lesezugriff auf das neu gewählte Dokument.' });
          return;
        }
        nextDocumentId = d.documentId;
      }
      let nextCategory = String(current.category || 'Termin');
      if (d.category !== undefined) {
        const cleanCat = d.category.trim();
        if (cleanCat) {
          const existingCat = await db.get<{ name: string }>(
            'SELECT name FROM calendar_categories WHERE LOWER(name) = LOWER(?)',
            [cleanCat]
          );
          nextCategory = existingCat?.name ?? cleanCat;
          if (!existingCat) {
            try {
              await db.run(
                'INSERT INTO calendar_categories (name, color, description) VALUES (?, ?, ?)',
                [nextCategory, '#0f766e', '']
              );
            } catch {
              // ignore duplicate race
            }
          }
        }
      }
      await db.run(
        `UPDATE calendar_events SET
          document_id = ?, title = ?, description = ?, event_date = ?, event_time = ?, category = ?, status = ?
         WHERE id = ?`,
        [
          nextDocumentId,
          d.title !== undefined ? d.title.trim() : current.title,
          d.description !== undefined ? d.description.trim() : current.description,
          d.eventDate ?? current.event_date,
          d.eventTime !== undefined ? d.eventTime : current.event_time,
          nextCategory,
          d.status ?? current.status,
          id,
        ]
      );
      const event = await db.get(
        `SELECT e.*, d.title as document_title, d.archive_serial_number as document_asn
         FROM calendar_events e
         LEFT JOIN documents d ON d.id = e.document_id
         WHERE e.id = ?`,
        [id]
      );
      res.json({ event });
    }
  );

  app.delete(
    '/api/v1/calendar/events/:id',
    requireAuth,
    requirePermission('calendar.write'),
    async (req: AuthedRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        res.status(400).json({ error: 'Ungültige Termin-ID.' });
        return;
      }
      const current = await db.get<{ owner_id: number | null; document_id: number | null }>(
        'SELECT owner_id, document_id FROM calendar_events WHERE id = ?',
        [id]
      );
      if (!current) {
        res.status(404).json({ error: 'Termin nicht gefunden.' });
        return;
      }
      const isEventOwner =
        current.owner_id !== null &&
        current.owner_id !== undefined &&
        Number(current.owner_id) === req.user!.id;
      if (current.document_id !== null && current.document_id !== undefined) {
        const canReadDoc = await canAccessDocument(db, req.user!, Number(current.document_id), 'read');
        if (!canReadDoc) {
          res.status(403).json({ error: 'Kein Lesezugriff auf das verknüpfte Dokument.' });
          return;
        }
        const canModifyDoc =
          (await canAccessDocument(db, req.user!, Number(current.document_id), 'delete')) ||
          (await canAccessDocument(db, req.user!, Number(current.document_id), 'write'));
        if (!hasPermission(req.user!, 'documents.manage_all') && !canModifyDoc && !isEventOwner) {
          res.status(403).json({ error: 'Keine Löschberechtigung.' });
          return;
        }
      } else if (!hasPermission(req.user!, 'documents.manage_all') && !isEventOwner) {
        res.status(403).json({ error: 'Keine Löschberechtigung.' });
        return;
      }
      await db.run('DELETE FROM calendar_events WHERE id = ?', [id]);
      res.json({ ok: true });
    }
  );

  app.post(
    '/api/v1/calendar/events/bulk-delete',
    requireAuth,
    requirePermission('calendar.write'),
    async (req: AuthedRequest, res) => {
      const schema = z.object({
        ids: z.array(z.number().int().positive()).min(1).max(100),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Ungültige Liste von Termin-IDs.' });
        return;
      }

      const uniqueIds = Array.from(new Set(parsed.data.ids));
      const deletedIds: number[] = [];
      let skippedCount = 0;
      let forbiddenCount = 0;

      for (const id of uniqueIds) {
        const current = await db.get<{ owner_id: number | null; document_id: number | null }>(
          'SELECT owner_id, document_id FROM calendar_events WHERE id = ?',
          [id]
        );
        if (!current) {
          skippedCount++;
          continue;
        }
        const isEventOwner =
          current.owner_id !== null &&
          current.owner_id !== undefined &&
          Number(current.owner_id) === req.user!.id;

        if (current.document_id !== null && current.document_id !== undefined) {
          const canReadDoc = await canAccessDocument(db, req.user!, Number(current.document_id), 'read');
          if (!canReadDoc) {
            forbiddenCount++;
            continue;
          }
          const canModifyDoc =
            (await canAccessDocument(db, req.user!, Number(current.document_id), 'delete')) ||
            (await canAccessDocument(db, req.user!, Number(current.document_id), 'write'));
          if (!hasPermission(req.user!, 'documents.manage_all') && !canModifyDoc && !isEventOwner) {
            forbiddenCount++;
            continue;
          }
        } else if (!hasPermission(req.user!, 'documents.manage_all') && !isEventOwner) {
          forbiddenCount++;
          continue;
        }

        await db.run('DELETE FROM calendar_events WHERE id = ?', [id]);
        deletedIds.push(id);
      }

      if (deletedIds.length === 0 && forbiddenCount > 0) {
        res.status(403).json({ error: 'Keine Löschberechtigung für die ausgewählten Termine.' });
        return;
      }

      res.json({
        ok: true,
        deletedCount: deletedIds.length,
        deletedIds,
        skippedCount: skippedCount + forbiddenCount,
      });
    }
  );

  // =========================================================================
  // Async Jobs Queue API
  // =========================================================================

  app.get(
    '/api/v1/jobs',
    requireAuth,
    requireAnyPermission([
      'documents.read',
      'documents.read_all',
      'documents.write',
      'documents.manage_all',
      'ai.manage',
    ]),
    async (req: AuthedRequest, res) => {
      const jobs = await db.query<Record<string, unknown>>(
        `SELECT j.*, d.title as document_title, d.archive_serial_number as document_asn
         FROM async_jobs j
         LEFT JOIN documents d ON d.id = j.document_id
         ORDER BY j.id DESC
         LIMIT 100`
      );
      const canSeeSystemJobs = hasAnyPermission(req.user!, [
        'documents.manage_all',
        'ai.manage',
        'settings.manage',
      ]);
      const filtered = [];
      for (const j of jobs) {
        if (!j.document_id) {
          if (canSeeSystemJobs) filtered.push(j);
        } else if (
          hasPermission(req.user!, 'documents.manage_all') ||
          hasPermission(req.user!, 'documents.read_all') ||
          (await canAccessDocument(db, req.user!, Number(j.document_id), 'read'))
        ) {
          filtered.push(j);
        }
      }
      res.json({ jobs: filtered });
    }
  );

  app.post('/api/v1/jobs/:id/retry', requireAuth, async (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'Ungültige Job-ID.' });
      return;
    }
    const job = await db.get<{ document_id: number; job_type: JobType }>(
      'SELECT document_id, job_type FROM async_jobs WHERE id = ?',
      [id]
    );
    if (!job) {
      res.status(404).json({ error: 'Aufgabe nicht gefunden.' });
      return;
    }
    if (!(await canAccessDocument(db, req.user!, job.document_id, 'write'))) {
      res.status(403).json({ error: 'Keine Berechtigung.' });
      return;
    }
    const newId = await enqueueJob(db, job.document_id, job.job_type);
    res.status(202).json({ jobId: newId });
  });

  // =========================================================================
  // Taxonomy (Correspondents, Document Types, Tags, Calendar Categories)
  // =========================================================================

  const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

  function hasTaxonomyWriteAccess(user: AuthUser, kind: string): boolean {
    if (kind === 'calendar_categories') {
      return hasAnyPermission(user, ['calendar.write', 'documents.manage_all']);
    }
    return hasAnyPermission(user, ['documents.write', 'documents.manage_all']);
  }

  app.get(
    '/api/v1/taxonomy',
    requireAuth,
    requireAnyPermission([
      'documents.read',
      'documents.read_all',
      'documents.write',
      'documents.manage_all',
      'calendar.read',
      'calendar.write',
    ]),
    async (req: AuthedRequest, res) => {
      const [scoped, calendarCategories] = await Promise.all([
        getScopedTaxonomyForUser(db, req.user!),
        db.query(
          `SELECT cc.id, cc.name, cc.color, cc.description, COUNT(ce.id) AS usage_count
           FROM calendar_categories cc
           LEFT JOIN calendar_events ce ON LOWER(ce.category) = LOWER(cc.name)
           GROUP BY cc.id, cc.name, cc.color, cc.description
           ORDER BY cc.name ASC`
        ),
      ]);
      res.json({
        correspondents: scoped.correspondents,
        documentTypes: scoped.documentTypes,
        tags: scoped.tags,
        calendarCategories: calendarCategories.map((r: any) => ({
          ...r,
          usage_count: Number(r.usage_count || 0),
        })),
      });
    }
  );

  async function inspectDocumentTaxonomyUsageForUser(
    user: AuthUser,
    kind: DocumentTaxonomyKind,
    itemId: number,
    createdBy: number | null
  ): Promise<{
    unwritableDocCount: number;
    readableDocCount: number;
    usedByOtherUsers: boolean;
  }> {
    const docRefRows =
      kind === 'correspondents'
        ? await db.query<{ id: number }>('SELECT id FROM documents WHERE correspondent_id = ?', [itemId])
        : kind === 'document_types'
          ? await db.query<{ id: number }>('SELECT id FROM documents WHERE document_type_id = ?', [itemId])
          : await db.query<{ id: number }>(
              'SELECT document_id AS id FROM document_tags WHERE tag_id = ?',
              [itemId]
            );

    let unwritableDocCount = 0;
    let readableDocCount = 0;
    for (const ref of docRefRows) {
      const docId = Number(ref.id);
      if (await canAccessDocument(db, user, docId, 'read')) {
        readableDocCount += 1;
      }
      if (!(await canAccessDocument(db, user, docId, 'write'))) {
        unwritableDocCount += 1;
      }
    }

    const otherLink = await db.get<{ user_id: number }>(
      'SELECT user_id FROM user_taxonomy_items WHERE kind = ? AND item_id = ? AND user_id <> ? LIMIT 1',
      [kind, itemId, user.id]
    );
    const otherCreator = createdBy !== null && Number(createdBy) !== user.id;
    let otherMailTag = false;
    if (kind === 'tags') {
      const mailRef = await db.get<{ id: number }>(
        'SELECT id FROM email_accounts WHERE default_tag_id = ? AND owner_id <> ? LIMIT 1',
        [itemId, user.id]
      );
      otherMailTag = Boolean(mailRef);
    }

    return {
      unwritableDocCount,
      readableDocCount,
      usedByOtherUsers: Boolean(otherLink) || otherCreator || otherMailTag,
    };
  }

  app.post('/api/v1/taxonomy/ai-cleanup/analyze', requireAuth, async (req: AuthedRequest, res) => {
    if (!hasAnyPermission(req.user!, ['documents.write', 'documents.manage_all'])) {
      res.status(403).json({
        error: 'Fehlende Berechtigung zum Analysieren und Aufräumen von Stammdaten.',
      });
      return;
    }

    const schema = z.object({
      scopes: z
        .array(z.enum(['document_types', 'tags', 'correspondents']))
        .min(1)
        .max(3)
        .default(['document_types', 'tags']),
      instructions: z.string().max(1000).optional(),
    });

    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Ungültige Analyse-Parameter.' });
      return;
    }

    try {
      const scoped = await getScopedTaxonomyForUser(db, req.user!);
      const result = await analyzeTaxonomyCleanupWithAi(db, {
        scopes: parsed.data.scopes,
        documentTypes: scoped.documentTypes.map((t: any) => ({
          id: Number(t.id),
          name: String(t.name),
          usageCount: Number(t.usage_count || 0),
        })),
        tags: scoped.tags.map((t: any) => ({
          id: Number(t.id),
          name: String(t.name),
          usageCount: Number(t.usage_count || 0),
        })),
        correspondents: scoped.correspondents.map((c: any) => ({
          id: Number(c.id),
          name: String(c.name),
          usageCount: Number(c.usage_count || 0),
        })),
        instructions: parsed.data.instructions,
      });

      res.json({
        ...result,
        analyzedCounts: {
          document_types: parsed.data.scopes.includes('document_types')
            ? scoped.documentTypes.length
            : 0,
          tags: parsed.data.scopes.includes('tags') ? scoped.tags.length : 0,
          correspondents: parsed.data.scopes.includes('correspondents')
            ? scoped.correspondents.length
            : 0,
        },
      });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'KI-Analyse der Stammdaten fehlgeschlagen.';
      res.status(502).json({ error: message });
    }
  });

  app.post('/api/v1/taxonomy/ai-cleanup/apply', requireAuth, async (req: AuthedRequest, res) => {
    if (!hasAnyPermission(req.user!, ['documents.write', 'documents.manage_all'])) {
      res.status(403).json({
        error: 'Fehlende Berechtigung zum Aufräumen von Stammdaten.',
      });
      return;
    }

    const actionSchema = z.object({
      kind: z.enum(['document_types', 'tags', 'correspondents']),
      action: z.enum(['merge', 'delete', 'rename']),
      sourceIds: z.array(z.number().int().positive()).min(1).max(200),
      targetName: z.string().trim().min(1).max(120).optional(),
    });

    const schema = z.object({
      actions: z.array(actionSchema).min(1).max(500),
    });

    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Ungültige Aufräum-Aktionen übermittelt.' });
      return;
    }

    try {
      const user = req.user!;
      const canManageAll = hasPermission(user, 'documents.manage_all');
      const visibleTax = await getVisibleTaxonomyIdSets(db, user);
      const insertTagSql =
        db.driver === 'mariadb'
          ? 'INSERT IGNORE INTO document_tags (document_id, tag_id) VALUES (?, ?)'
          : 'INSERT OR IGNORE INTO document_tags (document_id, tag_id) VALUES (?, ?)';

      const isVisibleForKind = (kind: DocumentTaxonomyKind, id: number): boolean => {
        if (canManageAll) return true;
        if (kind === 'correspondents') return visibleTax.correspondentIds.has(id);
        if (kind === 'document_types') return visibleTax.documentTypeIds.has(id);
        return visibleTax.tagIds.has(id);
      };

      const normalizeNameKey = (value: string): string =>
        value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('de-DE');

      const findExistingByName = async (
        kind: DocumentTaxonomyKind,
        targetName: string,
        excludeId?: number
      ): Promise<{ id: number; name: string } | undefined> => {
        const targetKey = normalizeNameKey(targetName);
        const rows = await db.query<{ id: number; name: string }>(
          `SELECT id, name FROM ${kind}`
        );
        for (const r of rows) {
          const rid = Number(r.id);
          if (excludeId !== undefined && rid === excludeId) continue;
          if (normalizeNameKey(String(r.name || '')) === targetKey) {
            return { id: rid, name: String(r.name) };
          }
        }
        // Fallback for DB-level collation matches (e.g. MariaDB ß/ss or accent-insensitive)
        const direct =
          excludeId !== undefined
            ? await db.get<{ id: number; name: string }>(
                `SELECT id, name FROM ${kind} WHERE name = ? AND id <> ?`,
                [targetName, excludeId]
              )
            : await db.get<{ id: number; name: string }>(
                `SELECT id, name FROM ${kind} WHERE name = ?`,
                [targetName]
              );
        if (direct) {
          return { id: Number(direct.id), name: String(direct.name) };
        }
        return undefined;
      };

      const getReferencingDocIds = async (
        kind: DocumentTaxonomyKind,
        itemId: number
      ): Promise<number[]> => {
        const rows =
          kind === 'correspondents'
            ? await db.query<{ id: number }>(
                'SELECT id FROM documents WHERE correspondent_id = ?',
                [itemId]
              )
            : kind === 'document_types'
              ? await db.query<{ id: number }>(
                  'SELECT id FROM documents WHERE document_type_id = ?',
                  [itemId]
                )
              : await db.query<{ id: number }>(
                  'SELECT document_id AS id FROM document_tags WHERE tag_id = ?',
                  [itemId]
                );
        return rows.map((r) => Number(r.id));
      };

      const hasRemainingGlobalRefs = async (
        kind: DocumentTaxonomyKind,
        itemId: number
      ): Promise<boolean> => {
        const docs = await getReferencingDocIds(kind, itemId);
        if (docs.length > 0) return true;
        if (kind === 'tags') {
          const mailRef = await db.get<{ id: number }>(
            'SELECT id FROM email_accounts WHERE default_tag_id = ? LIMIT 1',
            [itemId]
          );
          if (mailRef) return true;
        }
        if (!canManageAll) {
          const otherUserLink = await db.get<{ user_id: number }>(
            'SELECT user_id FROM user_taxonomy_items WHERE kind = ? AND item_id = ? AND user_id <> ? LIMIT 1',
            [kind, itemId, user.id]
          );
          if (otherUserLink) return true;
        }
        return false;
      };

      const findOrCreateTarget = async (
        kind: DocumentTaxonomyKind,
        targetName: string,
        fallbackColor = '#0f766e'
      ): Promise<{ id: number; name: string; existed: boolean }> => {
        const existing = await findExistingByName(kind, targetName);
        if (existing) {
          await linkUserTaxonomyItem(db, user.id, kind, existing.id);
          return { id: existing.id, name: existing.name, existed: true };
        }
        try {
          let insertedId = 0;
          if (kind === 'tags') {
            const r = await db.run('INSERT INTO tags (name, color, created_by) VALUES (?, ?, ?)', [
              targetName,
              fallbackColor,
              user.id,
            ]);
            insertedId = Number(r.lastInsertRowid);
          } else if (kind === 'document_types') {
            const r = await db.run(
              'INSERT INTO document_types (name, description, created_by) VALUES (?, ?, ?)',
              [targetName, '', user.id]
            );
            insertedId = Number(r.lastInsertRowid);
          } else {
            const r = await db.run(
              'INSERT INTO correspondents (name, match_pattern, description, created_by) VALUES (?, ?, ?, ?)',
              [targetName, '', '', user.id]
            );
            insertedId = Number(r.lastInsertRowid);
          }
          if (insertedId > 0) {
            await linkUserTaxonomyItem(db, user.id, kind, insertedId);
            return { id: insertedId, name: targetName, existed: false };
          }
        } catch {
          // Handle UNIQUE/collation collision (e.g. MariaDB ß=ss or concurrent insert)
        }
        const collided = await findExistingByName(kind, targetName);
        if (collided) {
          await linkUserTaxonomyItem(db, user.id, kind, collided.id);
          return { id: collided.id, name: collided.name, existed: true };
        }
        throw new Error(`Ziel-Eintrag „${targetName}“ konnte nicht angelegt werden.`);
      };

      const migrateSourceToTarget = async (
        kind: DocumentTaxonomyKind,
        srcId: number,
        targetId: number
      ): Promise<{ touched: number; removedGlobally: boolean; blockedByReadOnlyDocs: boolean }> => {
        if (srcId === targetId) {
          return { touched: 0, removedGlobally: false, blockedByReadOnlyDocs: false };
        }
        let touched = 0;
        let unwritableReadableDocs = 0;
        const docIds = await getReferencingDocIds(kind, srcId);
        for (const docId of docIds) {
          if (!canManageAll && !(await canAccessDocument(db, user, docId, 'write'))) {
            if (await canAccessDocument(db, user, docId, 'read')) {
              unwritableReadableDocs += 1;
            }
            continue;
          }
          if (kind === 'document_types') {
            await db.run(
              "UPDATE documents SET document_type_id = ?, updated_at = datetime('now') WHERE id = ?",
              [targetId, docId]
            );
          } else if (kind === 'correspondents') {
            await db.run(
              "UPDATE documents SET correspondent_id = ?, updated_at = datetime('now') WHERE id = ?",
              [targetId, docId]
            );
          } else {
            await db.run(insertTagSql, [docId, targetId]);
            await db.run('DELETE FROM document_tags WHERE document_id = ? AND tag_id = ?', [
              docId,
              srcId,
            ]);
          }
          touched += 1;
        }

        if (kind === 'tags') {
          if (canManageAll) {
            await db.run(
              'UPDATE email_accounts SET default_tag_id = ? WHERE default_tag_id = ?',
              [targetId, srcId]
            );
          } else {
            await db.run(
              'UPDATE email_accounts SET default_tag_id = ? WHERE default_tag_id = ? AND owner_id = ?',
              [targetId, srcId, user.id]
            );
          }
        }

        await unlinkUserTaxonomyItem(db, user.id, kind, srcId);
        await db.run(`UPDATE ${kind} SET created_by = NULL WHERE id = ? AND created_by = ?`, [
          srcId,
          user.id,
        ]);

        let removedGlobally = false;
        if (canManageAll || !(await hasRemainingGlobalRefs(kind, srcId))) {
          await deleteTaxonomyLinksForItem(db, kind, srcId);
          await db.run(`DELETE FROM ${kind} WHERE id = ?`, [srcId]);
          removedGlobally = true;
        }
        return {
          touched,
          removedGlobally,
          blockedByReadOnlyDocs: !removedGlobally && touched === 0 && unwritableReadableDocs > 0,
        };
      };

      let mergedCount = 0;
      let renamedCount = 0;
      let deletedCount = 0;
      let updatedDocuments = 0;
      let skipped = 0;
      const appliedIndices: number[] = [];
      const skippedReasons: string[] = [];

      for (let idx = 0; idx < parsed.data.actions.length; idx++) {
        const item = parsed.data.actions[idx];
        const { kind, action } = item;
        const uniqueSourceIds = Array.from(new Set(item.sourceIds)).filter((id) =>
          isVisibleForKind(kind, id)
        );
        if (uniqueSourceIds.length === 0) {
          skipped += 1;
          skippedReasons.push('Eintrag nicht mehr vorhanden oder nicht sichtbar.');
          continue;
        }

        try {
          if (action === 'merge') {
            const targetName = (item.targetName || '').trim().replace(/\s+/g, ' ');
            if (!targetName) {
              skipped += 1;
              skippedReasons.push('Zielname fehlt für Zusammenführung.');
              continue;
            }
            if (kind === 'tags' && isDateLikeTag(targetName)) {
              skipped += 1;
              skippedReasons.push(
                `„${targetName}“ ist eine Datumsangabe und als Schlagwort nicht zulässig.`
              );
              continue;
            }
            const existingTargetCheck = await findExistingByName(kind, targetName);
            const canSingleMergeIntoExisting =
              uniqueSourceIds.length === 1 &&
              existingTargetCheck !== undefined &&
              existingTargetCheck.id !== uniqueSourceIds[0];
            if (uniqueSourceIds.length < 2 && !canSingleMergeIntoExisting) {
              skipped += 1;
              skippedReasons.push(
                `Für „${targetName}“ werden mindestens zwei Einträge zum Zusammenführen benötigt.`
              );
              continue;
            }
            let fallbackColor = '#0f766e';
            if (kind === 'tags') {
              const firstTag = await db.get<{ color: string }>(
                'SELECT color FROM tags WHERE id = ?',
                [uniqueSourceIds[0]]
              );
              if (firstTag?.color) fallbackColor = firstTag.color;
            }
            const target = await findOrCreateTarget(kind, targetName, fallbackColor);
            if (target.existed && target.name !== targetName && canManageAll) {
              try {
                await db.run(`UPDATE ${kind} SET name = ? WHERE id = ?`, [targetName, target.id]);
              } catch {
                // ignore casing collision on MariaDB
              }
            }
            let anyMigrated = false;
            let blockedOnly = false;
            for (const srcId of uniqueSourceIds) {
              if (srcId === target.id) continue;
              const existsRow = await db.get<{ id: number }>(
                `SELECT id FROM ${kind} WHERE id = ?`,
                [srcId]
              );
              if (!existsRow) continue;
              const resMig = await migrateSourceToTarget(kind, srcId, target.id);
              updatedDocuments += resMig.touched;
              if (resMig.touched > 0 || resMig.removedGlobally || !resMig.blockedByReadOnlyDocs) {
                anyMigrated = true;
              } else if (resMig.blockedByReadOnlyDocs) {
                blockedOnly = true;
              }
            }
            if (anyMigrated) {
              mergedCount += 1;
              appliedIndices.push(idx);
            } else {
              skipped += 1;
              skippedReasons.push(
                blockedOnly
                  ? `„${targetName}“ konnte nicht zusammengeführt werden (Dokumente sind schreibgeschützt).`
                  : `Keine Änderungen für Zusammenführung „${targetName}“ erforderlich.`
              );
            }
            continue;
          }

          if (action === 'rename') {
            const srcId = uniqueSourceIds[0];
            const targetName = (item.targetName || '').trim().replace(/\s+/g, ' ');
            if (!targetName) {
              skipped += 1;
              skippedReasons.push('Zielname fehlt für Umbenennung.');
              continue;
            }
            if (kind === 'tags' && isDateLikeTag(targetName)) {
              skipped += 1;
              skippedReasons.push(
                `„${targetName}“ ist eine Datumsangabe und als Schlagwort nicht zulässig.`
              );
              continue;
            }
            const current = await db.get<{
              id: number;
              name: string;
              created_by: number | null;
              color?: string;
            }>(
              kind === 'tags'
                ? 'SELECT id, name, created_by, color FROM tags WHERE id = ?'
                : `SELECT id, name, created_by FROM ${kind} WHERE id = ?`,
              [srcId]
            );
            if (!current) {
              skipped += 1;
              skippedReasons.push('Zu umbenennender Eintrag nicht mehr vorhanden.');
              continue;
            }
            const existingTarget = await findExistingByName(kind, targetName, srcId);
            if (existingTarget) {
              await linkUserTaxonomyItem(db, user.id, kind, existingTarget.id);
              const resMig = await migrateSourceToTarget(kind, srcId, existingTarget.id);
              updatedDocuments += resMig.touched;
              if (resMig.blockedByReadOnlyDocs) {
                skipped += 1;
                skippedReasons.push(
                  `„${current.name}“ konnte nicht zu „${targetName}“ zusammengeführt werden (Dokumente sind schreibgeschützt).`
                );
              } else {
                mergedCount += 1;
                appliedIndices.push(idx);
              }
              continue;
            }

            let canRenameInPlace = canManageAll;
            if (!canRenameInPlace) {
              const usage = await inspectDocumentTaxonomyUsageForUser(
                user,
                kind,
                srcId,
                current.created_by
              );
              canRenameInPlace = usage.unwritableDocCount === 0 && !usage.usedByOtherUsers;
            }

            if (canRenameInPlace) {
              try {
                await db.run(`UPDATE ${kind} SET name = ? WHERE id = ?`, [targetName, srcId]);
                renamedCount += 1;
                appliedIndices.push(idx);
              } catch {
                // Fallback if DB collation treats targetName as duplicate of another row
                const collided = await findExistingByName(kind, targetName, srcId);
                if (collided) {
                  await linkUserTaxonomyItem(db, user.id, kind, collided.id);
                  const resMig = await migrateSourceToTarget(kind, srcId, collided.id);
                  updatedDocuments += resMig.touched;
                  mergedCount += 1;
                  appliedIndices.push(idx);
                } else {
                  throw new Error(`„${current.name}“ konnte nicht in „${targetName}“ umbenannt werden.`);
                }
              }
            } else {
              const target = await findOrCreateTarget(
                kind,
                targetName,
                current.color || '#0f766e'
              );
              const resMig = await migrateSourceToTarget(kind, srcId, target.id);
              updatedDocuments += resMig.touched;
              if (resMig.blockedByReadOnlyDocs) {
                skipped += 1;
                skippedReasons.push(
                  `„${current.name}“ konnte nicht umbenannt werden (Dokumente sind schreibgeschützt).`
                );
              } else {
                renamedCount += 1;
                appliedIndices.push(idx);
              }
            }
            continue;
          }

          // action === 'delete'
          let deletedAny = false;
          let blockedOnly = false;
          for (const srcId of uniqueSourceIds) {
            const existsRow = await db.get<{ id: number; name: string }>(
              `SELECT id, name FROM ${kind} WHERE id = ?`,
              [srcId]
            );
            if (!existsRow) continue;

            let touchedHere = 0;
            let unwritableReadableDocs = 0;
            const docIds = await getReferencingDocIds(kind, srcId);
            for (const docId of docIds) {
              if (!canManageAll && !(await canAccessDocument(db, user, docId, 'write'))) {
                if (await canAccessDocument(db, user, docId, 'read')) {
                  unwritableReadableDocs += 1;
                }
                continue;
              }
              if (kind === 'document_types') {
                await db.run(
                  "UPDATE documents SET document_type_id = NULL, updated_at = datetime('now') WHERE id = ?",
                  [docId]
                );
              } else if (kind === 'correspondents') {
                await db.run(
                  "UPDATE documents SET correspondent_id = NULL, updated_at = datetime('now') WHERE id = ?",
                  [docId]
                );
              } else {
                await db.run('DELETE FROM document_tags WHERE document_id = ? AND tag_id = ?', [
                  docId,
                  srcId,
                ]);
              }
              touchedHere += 1;
              updatedDocuments += 1;
            }

            if (kind === 'tags') {
              if (canManageAll) {
                await db.run(
                  'UPDATE email_accounts SET default_tag_id = NULL WHERE default_tag_id = ?',
                  [srcId]
                );
              } else {
                await db.run(
                  'UPDATE email_accounts SET default_tag_id = NULL WHERE default_tag_id = ? AND owner_id = ?',
                  [srcId, user.id]
                );
              }
            }

            await unlinkUserTaxonomyItem(db, user.id, kind, srcId);
            await db.run(`UPDATE ${kind} SET created_by = NULL WHERE id = ? AND created_by = ?`, [
              srcId,
              user.id,
            ]);

            let removedGlobally = false;
            if (canManageAll || !(await hasRemainingGlobalRefs(kind, srcId))) {
              await deleteTaxonomyLinksForItem(db, kind, srcId);
              await db.run(`DELETE FROM ${kind} WHERE id = ?`, [srcId]);
              removedGlobally = true;
            }

            if (removedGlobally || touchedHere > 0 || unwritableReadableDocs === 0) {
              deletedAny = true;
            } else {
              blockedOnly = true;
            }
          }

          if (deletedAny) {
            deletedCount += 1;
            appliedIndices.push(idx);
          } else {
            skipped += 1;
            skippedReasons.push(
              blockedOnly
                ? 'Eintrag ist noch mit schreibgeschützten Dokumenten verknüpft und konnte nicht entfernt werden.'
                : 'Eintrag wurde bereits entfernt.'
            );
          }
        } catch (actionErr: unknown) {
          skipped += 1;
          skippedReasons.push(
            actionErr instanceof Error ? actionErr.message : 'Aktion konnte nicht ausgeführt werden.'
          );
        }
      }

      res.json({
        ok: true,
        appliedCount: mergedCount + renamedCount + deletedCount,
        mergedCount,
        renamedCount,
        deletedCount,
        updatedDocuments,
        skipped,
        appliedIndices,
        skippedReasons: skippedReasons.slice(0, 10),
      });
    } catch (err: unknown) {
      console.error('Failed to apply AI taxonomy cleanup:', err);
      const message =
        err instanceof Error ? err.message : 'Aufräum-Aktionen konnten nicht angewendet werden.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/v1/taxonomy/:kind', requireAuth, async (req: AuthedRequest, res) => {
    const kind = String(req.params.kind || '');
    if (!['correspondents', 'document_types', 'tags', 'calendar_categories'].includes(kind)) {
      res.status(400).json({ error: 'Unbekannte Taxonomie-Kategorie.' });
      return;
    }
    if (!hasTaxonomyWriteAccess(req.user!, kind)) {
      res.status(403).json({
        error:
          kind === 'calendar_categories'
            ? 'Fehlende Berechtigung zum Anlegen von Kalender-Kategorien.'
            : 'Fehlende Berechtigung zum Anlegen von Stammdaten.',
      });
      return;
    }

    const schema = z.object({
      name: z.string().trim().min(1).max(kind === 'calendar_categories' ? 60 : 120),
      color: z.string().trim().regex(HEX_COLOR_RE).optional(),
      description: z.string().trim().max(300).optional(),
      match_pattern: z.string().trim().max(255).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Bitte geben Sie einen gültigen Namen (und ggf. gültige Hex-Farbe) an.' });
      return;
    }

    const cleanName = parsed.data.name;
    const cleanColor = parsed.data.color || '#0f766e';
    const cleanDesc = parsed.data.description || '';
    const cleanPattern = parsed.data.match_pattern || '';

    try {
      if (kind === 'correspondents') {
        const visibleTax = await getVisibleTaxonomyIdSets(db, req.user!);
        const dup = await db.get<{ id: number; name: string }>(
          'SELECT id, name FROM correspondents WHERE LOWER(name) = LOWER(?)',
          [cleanName]
        );
        if (dup) {
          if (visibleTax.correspondentIds.has(Number(dup.id))) {
            res.status(409).json({ error: 'Ein Absender mit diesem Namen existiert bereits.' });
            return;
          }
          await linkUserTaxonomyItem(db, req.user!.id, 'correspondents', Number(dup.id));
          const item = {
            id: Number(dup.id),
            name: dup.name,
            match_pattern: '',
            description: '',
            usage_count: 0,
          };
          res.status(201).json({ ...item, item });
          return;
        }
        const r = await db.run(
          'INSERT INTO correspondents (name, match_pattern, description, created_by) VALUES (?, ?, ?, ?)',
          [cleanName, cleanPattern, cleanDesc, req.user!.id]
        );
        await linkUserTaxonomyItem(db, req.user!.id, 'correspondents', r.lastInsertRowid);
        const item = {
          id: r.lastInsertRowid,
          name: cleanName,
          match_pattern: cleanPattern,
          description: cleanDesc,
          usage_count: 0,
        };
        res.status(201).json({ ...item, item });
        return;
      }

      if (kind === 'document_types') {
        const visibleTax = await getVisibleTaxonomyIdSets(db, req.user!);
        const dup = await db.get<{ id: number; name: string }>(
          'SELECT id, name FROM document_types WHERE LOWER(name) = LOWER(?)',
          [cleanName]
        );
        if (dup) {
          if (visibleTax.documentTypeIds.has(Number(dup.id))) {
            res.status(409).json({ error: 'Ein Dokumenttyp mit diesem Namen existiert bereits.' });
            return;
          }
          await linkUserTaxonomyItem(db, req.user!.id, 'document_types', Number(dup.id));
          const item = {
            id: Number(dup.id),
            name: dup.name,
            description: '',
            usage_count: 0,
          };
          res.status(201).json({ ...item, item });
          return;
        }
        const r = await db.run(
          'INSERT INTO document_types (name, description, created_by) VALUES (?, ?, ?)',
          [cleanName, cleanDesc, req.user!.id]
        );
        await linkUserTaxonomyItem(db, req.user!.id, 'document_types', r.lastInsertRowid);
        const item = {
          id: r.lastInsertRowid,
          name: cleanName,
          description: cleanDesc,
          usage_count: 0,
        };
        res.status(201).json({ ...item, item });
        return;
      }

      if (kind === 'tags') {
        const visibleTax = await getVisibleTaxonomyIdSets(db, req.user!);
        const dup = await db.get<{ id: number; name: string; color: string }>(
          'SELECT id, name, color FROM tags WHERE LOWER(name) = LOWER(?)',
          [cleanName]
        );
        if (dup) {
          if (visibleTax.tagIds.has(Number(dup.id))) {
            res.status(409).json({ error: 'Ein Schlagwort mit diesem Namen existiert bereits.' });
            return;
          }
          await linkUserTaxonomyItem(db, req.user!.id, 'tags', Number(dup.id));
          const item = {
            id: Number(dup.id),
            name: dup.name,
            color: dup.color || cleanColor,
            usage_count: 0,
          };
          res.status(201).json({ ...item, item });
          return;
        }
        const r = await db.run('INSERT INTO tags (name, color, created_by) VALUES (?, ?, ?)', [
          cleanName,
          cleanColor,
          req.user!.id,
        ]);
        await linkUserTaxonomyItem(db, req.user!.id, 'tags', r.lastInsertRowid);
        const item = {
          id: r.lastInsertRowid,
          name: cleanName,
          color: cleanColor,
          usage_count: 0,
        };
        res.status(201).json({ ...item, item });
        return;
      }

      // calendar_categories
      const dup = await db.get<{ id: number }>(
        'SELECT id FROM calendar_categories WHERE LOWER(name) = LOWER(?)',
        [cleanName]
      );
      if (dup) {
        res.status(409).json({ error: 'Eine Kalender-Kategorie mit diesem Namen existiert bereits.' });
        return;
      }
      const r = await db.run(
        'INSERT INTO calendar_categories (name, color, description) VALUES (?, ?, ?)',
        [cleanName, cleanColor, cleanDesc]
      );
      const item = {
        id: r.lastInsertRowid,
        name: cleanName,
        color: cleanColor,
        description: cleanDesc,
        usage_count: 0,
      };
      res.status(201).json({ ...item, item });
    } catch {
      res.status(409).json({ error: 'Eintrag mit diesem Namen existiert bereits.' });
    }
  });

  app.patch('/api/v1/taxonomy/:kind/:id', requireAuth, async (req: AuthedRequest, res) => {
    const kind = String(req.params.kind || '');
    const id = Number(req.params.id);
    if (!['correspondents', 'document_types', 'tags', 'calendar_categories'].includes(kind)) {
      res.status(400).json({ error: 'Unbekannte Taxonomie-Kategorie.' });
      return;
    }
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Ungültige Eintrags-ID.' });
      return;
    }
    if (!hasTaxonomyWriteAccess(req.user!, kind)) {
      res.status(403).json({
        error:
          kind === 'calendar_categories'
            ? 'Fehlende Berechtigung zum Bearbeiten von Kalender-Kategorien.'
            : 'Fehlende Berechtigung zum Bearbeiten von Stammdaten.',
      });
      return;
    }

    const schema = z.object({
      name: z.string().trim().min(1).max(kind === 'calendar_categories' ? 60 : 120).optional(),
      color: z.string().trim().regex(HEX_COLOR_RE).optional(),
      description: z.string().trim().max(300).optional(),
      match_pattern: z.string().trim().max(255).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Ungültige Eingabedaten (Name oder Farbcode prüfen).' });
      return;
    }

    const d = parsed.data;
    const canManageAll = hasPermission(req.user!, 'documents.manage_all');

    try {
      if (kind === 'correspondents') {
        const visibleTax = await getVisibleTaxonomyIdSets(db, req.user!);
        if (!visibleTax.correspondentIds.has(id)) {
          res.status(404).json({ error: 'Absender nicht gefunden.' });
          return;
        }
        const current = await db.get<{
          id: number;
          name: string;
          match_pattern: string;
          description: string;
          created_by: number | null;
        }>('SELECT id, name, match_pattern, description, created_by FROM correspondents WHERE id = ?', [id]);
        if (!current) {
          res.status(404).json({ error: 'Absender nicht gefunden.' });
          return;
        }
        if (!canManageAll) {
          const usage = await inspectDocumentTaxonomyUsageForUser(
            req.user!,
            'correspondents',
            id,
            current.created_by
          );
          if (usage.unwritableDocCount > 0 || usage.usedByOtherUsers) {
            res.status(403).json({
              error: 'Dieser Absender wird auch anderweitig verwendet und kann nicht geändert werden.',
            });
            return;
          }
        }
        const nextName = d.name ?? current.name;
        const dup = await db.get<{ id: number }>(
          'SELECT id FROM correspondents WHERE LOWER(name) = LOWER(?) AND id <> ?',
          [nextName, id]
        );
        if (dup) {
          res.status(409).json({ error: 'Dieser Name ist bereits vergeben.' });
          return;
        }
        const nextPattern = d.match_pattern !== undefined ? d.match_pattern : current.match_pattern;
        const nextDesc = d.description !== undefined ? d.description : current.description;
        await db.run(
          'UPDATE correspondents SET name = ?, match_pattern = ?, description = ? WHERE id = ?',
          [nextName, nextPattern, nextDesc, id]
        );
        const item = { id, name: nextName, match_pattern: nextPattern, description: nextDesc };
        res.json({ ...item, item });
        return;
      }

      if (kind === 'document_types') {
        const visibleTax = await getVisibleTaxonomyIdSets(db, req.user!);
        if (!visibleTax.documentTypeIds.has(id)) {
          res.status(404).json({ error: 'Dokumenttyp nicht gefunden.' });
          return;
        }
        const current = await db.get<{
          id: number;
          name: string;
          description: string;
          created_by: number | null;
        }>('SELECT id, name, description, created_by FROM document_types WHERE id = ?', [id]);
        if (!current) {
          res.status(404).json({ error: 'Dokumenttyp nicht gefunden.' });
          return;
        }
        if (!canManageAll) {
          const usage = await inspectDocumentTaxonomyUsageForUser(
            req.user!,
            'document_types',
            id,
            current.created_by
          );
          if (usage.unwritableDocCount > 0 || usage.usedByOtherUsers) {
            res.status(403).json({
              error: 'Dieser Dokumenttyp wird auch anderweitig verwendet und kann nicht geändert werden.',
            });
            return;
          }
        }
        const nextName = d.name ?? current.name;
        const dup = await db.get<{ id: number }>(
          'SELECT id FROM document_types WHERE LOWER(name) = LOWER(?) AND id <> ?',
          [nextName, id]
        );
        if (dup) {
          res.status(409).json({ error: 'Dieser Name ist bereits vergeben.' });
          return;
        }
        const nextDesc = d.description !== undefined ? d.description : current.description;
        await db.run('UPDATE document_types SET name = ?, description = ? WHERE id = ?', [
          nextName,
          nextDesc,
          id,
        ]);
        const item = { id, name: nextName, description: nextDesc };
        res.json({ ...item, item });
        return;
      }

      if (kind === 'tags') {
        const visibleTax = await getVisibleTaxonomyIdSets(db, req.user!);
        if (!visibleTax.tagIds.has(id)) {
          res.status(404).json({ error: 'Schlagwort nicht gefunden.' });
          return;
        }
        const current = await db.get<{
          id: number;
          name: string;
          color: string;
          created_by: number | null;
        }>('SELECT id, name, color, created_by FROM tags WHERE id = ?', [id]);
        if (!current) {
          res.status(404).json({ error: 'Schlagwort nicht gefunden.' });
          return;
        }
        if (!canManageAll) {
          const usage = await inspectDocumentTaxonomyUsageForUser(
            req.user!,
            'tags',
            id,
            current.created_by
          );
          if (usage.unwritableDocCount > 0 || usage.usedByOtherUsers) {
            res.status(403).json({
              error: 'Dieses Schlagwort wird auch anderweitig verwendet und kann nicht geändert werden.',
            });
            return;
          }
        }
        const nextName = d.name ?? current.name;
        const dup = await db.get<{ id: number }>(
          'SELECT id FROM tags WHERE LOWER(name) = LOWER(?) AND id <> ?',
          [nextName, id]
        );
        if (dup) {
          res.status(409).json({ error: 'Dieser Name ist bereits vergeben.' });
          return;
        }
        const nextColor = d.color ?? current.color;
        await db.run('UPDATE tags SET name = ?, color = ? WHERE id = ?', [nextName, nextColor, id]);
        const item = { id, name: nextName, color: nextColor };
        res.json({ ...item, item });
        return;
      }

      // calendar_categories
      const current = await db.get<{
        id: number;
        name: string;
        color: string;
        description: string;
      }>('SELECT id, name, color, description FROM calendar_categories WHERE id = ?', [id]);
      if (!current) {
        res.status(404).json({ error: 'Kalender-Kategorie nicht gefunden.' });
        return;
      }
      const nextName = d.name ?? current.name;
      const dup = await db.get<{ id: number }>(
        'SELECT id FROM calendar_categories WHERE LOWER(name) = LOWER(?) AND id <> ?',
        [nextName, id]
      );
      if (dup) {
        res.status(409).json({ error: 'Eine andere Kalender-Kategorie trägt bereits diesen Namen.' });
        return;
      }
      const nextColor = d.color ?? current.color;
      const nextDesc = d.description !== undefined ? d.description : current.description;
      await db.run(
        'UPDATE calendar_categories SET name = ?, color = ?, description = ? WHERE id = ?',
        [nextName, nextColor, nextDesc, id]
      );
      if (nextName !== current.name) {
        await db.run('UPDATE calendar_events SET category = ? WHERE LOWER(category) = LOWER(?)', [
          nextName,
          current.name,
        ]);
      }
      const item = { id, name: nextName, color: nextColor, description: nextDesc };
      res.json({ ...item, item });
    } catch {
      res.status(409).json({ error: 'Name wird bereits verwendet.' });
    }
  });

  app.delete('/api/v1/taxonomy/:kind/:id', requireAuth, async (req: AuthedRequest, res) => {
    const kind = String(req.params.kind || '');
    const id = Number(req.params.id);
    if (!['correspondents', 'document_types', 'tags', 'calendar_categories'].includes(kind)) {
      res.status(400).json({ error: 'Unbekannte Taxonomie-Kategorie.' });
      return;
    }
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Ungültige Eintrags-ID.' });
      return;
    }
    if (!hasTaxonomyWriteAccess(req.user!, kind)) {
      res.status(403).json({
        error:
          kind === 'calendar_categories'
            ? 'Fehlende Berechtigung zum Löschen von Kalender-Kategorien.'
            : 'Fehlende Berechtigung zum Löschen von Stammdaten.',
      });
      return;
    }

    const canManageAll = hasPermission(req.user!, 'documents.manage_all');

    if (kind === 'correspondents' || kind === 'document_types' || kind === 'tags') {
      const visibleTax = await getVisibleTaxonomyIdSets(db, req.user!);
      const isVisible =
        kind === 'correspondents'
          ? visibleTax.correspondentIds.has(id)
          : kind === 'document_types'
            ? visibleTax.documentTypeIds.has(id)
            : visibleTax.tagIds.has(id);
      const notFoundMsg =
        kind === 'correspondents'
          ? 'Absender nicht gefunden.'
          : kind === 'document_types'
            ? 'Dokumenttyp nicht gefunden.'
            : 'Schlagwort nicht gefunden.';

      if (!isVisible) {
        res.status(404).json({ error: notFoundMsg });
        return;
      }

      const current = await db.get<{ id: number; created_by: number | null }>(
        `SELECT id, created_by FROM ${kind} WHERE id = ?`,
        [id]
      );
      if (!current) {
        res.status(404).json({ error: notFoundMsg });
        return;
      }

      if (!canManageAll) {
        const usage = await inspectDocumentTaxonomyUsageForUser(
          req.user!,
          kind,
          id,
          current.created_by
        );
        if (usage.unwritableDocCount > 0 || usage.usedByOtherUsers) {
          if (usage.readableDocCount === 0) {
            // Item is only personally linked for this user (not on any readable doc):
            // remove only their personal link so it disappears cleanly without leaking cross-user usage.
            await unlinkUserTaxonomyItem(db, req.user!.id, kind, id);
            await db.run(`UPDATE ${kind} SET created_by = NULL WHERE id = ? AND created_by = ?`, [
              id,
              req.user!.id,
            ]);
            if (kind === 'tags') {
              await db.run(
                'UPDATE email_accounts SET default_tag_id = NULL WHERE owner_id = ? AND default_tag_id = ?',
                [req.user!.id, id]
              );
            }
            res.json({ ok: true, id });
            return;
          }
          res.status(403).json({
            error: 'Dieser Eintrag wird noch von anderen geschützten Dokumenten verwendet und kann nicht gelöscht werden.',
          });
          return;
        }
      }

      await deleteTaxonomyLinksForItem(db, kind, id);
      await db.run(`DELETE FROM ${kind} WHERE id = ?`, [id]);
      res.json({ ok: true, id });
      return;
    }

    // calendar_categories
    const current = await db.get<{ id: number; name: string }>(
      'SELECT id, name FROM calendar_categories WHERE id = ?',
      [id]
    );
    if (!current) {
      res.status(404).json({ error: 'Kalender-Kategorie nicht gefunden.' });
      return;
    }
    const totalRow = await db.get<{ count: number }>(
      'SELECT COUNT(*) as count FROM calendar_categories'
    );
    if (!totalRow || Number(totalRow.count) <= 1) {
      res.status(400).json({ error: 'Mindestens eine Kalender-Kategorie muss bestehen bleiben.' });
      return;
    }
    if (!canManageAll) {
      const refs = await db.query<{ document_id: number | null; owner_id: number | null }>(
        'SELECT document_id, owner_id FROM calendar_events WHERE LOWER(category) = LOWER(?)',
        [current.name]
      );
      for (const ref of refs) {
        const isOwnEvent = ref.owner_id !== null && Number(ref.owner_id) === req.user!.id;
        const canWriteDoc =
          ref.document_id !== null
            ? await canAccessDocument(db, req.user!, Number(ref.document_id), 'write')
            : false;
        if (!isOwnEvent && !canWriteDoc) {
          res.status(403).json({
            error: 'Diese Kategorie wird noch von Terminen anderer Benutzer verwendet und kann nicht gelöscht werden.',
          });
          return;
        }
      }
    }
    await db.run('DELETE FROM calendar_categories WHERE id = ?', [id]);
    res.json({ ok: true, id });
  });

  // =========================================================================
  // Users, Groups & Granular Permissions Administration
  // =========================================================================

  app.get(
    '/api/v1/users',
    requireAuth,
    requireAnyPermission([
      'users.manage',
      'groups.manage',
      'documents.share',
      'documents.assign',
      'documents.manage_all',
      'settings.manage',
    ]),
    async (req: AuthedRequest, res) => {
      const canManageUsers = hasPermission(req.user!, 'users.manage');
      const canManageGroups = hasPermission(req.user!, 'groups.manage');

      // Minimal active directory for share/assign pickers; full details strictly for users.manage
      const rows = await db.query<{
        id: number;
        username: string;
        email: string | null;
        display_name: string;
        permissions_json: string;
        is_active: number;
        totp_enabled: number;
        created_at: string;
        last_login_at: string | null;
      }>(
        canManageUsers
          ? 'SELECT id, username, email, display_name, permissions_json, is_active, totp_enabled, created_at, last_login_at FROM users ORDER BY id ASC'
          : 'SELECT id, username, email, display_name, permissions_json, is_active, totp_enabled, created_at, last_login_at FROM users WHERE is_active = 1 ORDER BY id ASC'
      );

      if (!canManageUsers) {
        const minimalUsers = rows.map((u) => ({
          id: u.id,
          username: u.username,
          email: u.id === req.user!.id ? u.email || null : null,
          display_name: u.display_name,
          is_active: true,
          group_ids: [] as number[],
        }));
        res.json({
          users: minimalUsers,
          availablePermissions: canManageGroups ? ALL_PERMISSIONS : [],
        });
        return;
      }

      const allGroups = await db.query<{ id: number; permissions_json: string }>(
        'SELECT id, permissions_json FROM user_groups'
      );
      const groupPermMap = new Map<number, string[]>();
      for (const g of allGroups) {
        try {
          groupPermMap.set(g.id, JSON.parse(g.permissions_json || '[]') as string[]);
        } catch {
          groupPermMap.set(g.id, []);
        }
      }

      const memberships = await db.query<{ group_id: number; user_id: number }>(
        'SELECT group_id, user_id FROM user_group_members'
      );
      const groupsByUser = new Map<number, number[]>();
      for (const m of memberships) {
        const list = groupsByUser.get(m.user_id) || [];
        list.push(m.group_id);
        groupsByUser.set(m.user_id, list);
      }

      const users = rows.map((u) => {
        const userGroupIds = groupsByUser.get(u.id) || [];
        let directPerms: string[] = [];
        try {
          directPerms = JSON.parse(u.permissions_json || '[]') as string[];
        } catch {
          directPerms = [];
        }
        const effectiveSet = new Set<string>(directPerms);
        for (const gid of userGroupIds) {
          for (const p of groupPermMap.get(gid) || []) {
            effectiveSet.add(p);
          }
        }

        return {
          id: u.id,
          username: u.username,
          email: u.email || null,
          display_name: u.display_name,
          is_active: Boolean(u.is_active),
          totp_enabled: Boolean(u.totp_enabled),
          permissions: directPerms,
          effective_permissions: Array.from(effectiveSet),
          group_ids: userGroupIds,
          created_at: u.created_at,
          last_login_at: u.last_login_at,
        };
      });
      res.json({ users, availablePermissions: ALL_PERMISSIONS });
    }
  );

  app.post(
    '/api/v1/users',
    requireAuth,
    requirePermission('users.manage'),
    async (req, res) => {
      const schema = z.object({
        username: z
          .string()
          .trim()
          .refine((v) => isValidUsername(v), {
            message:
              'Benutzername muss 3–64 Zeichen lang sein und darf nur Buchstaben, Ziffern sowie . _ - enthalten.',
          }),
        email: z
          .string()
          .trim()
          .optional()
          .nullable()
          .refine((v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), {
            message: 'Bitte eine gültige E-Mail-Adresse eingeben oder leer lassen.',
          }),
        displayName: z.string().min(2).max(120),
        password: z.string().min(8).max(128),
        permissions: z.array(z.string()).optional().default([]),
        groupIds: z.array(z.number().int()).optional().default([]),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Ungültige Benutzerdaten.' });
        return;
      }

      const d = parsed.data;
      const cleanPerms = d.permissions.filter((p) =>
        (ALL_PERMISSIONS as readonly string[]).includes(p)
      );
      const normalizedEmail = d.email && d.email.trim() ? d.email.trim().toLowerCase() : null;
      try {
        const inserted = await db.run(
          `INSERT INTO users (username, email, display_name, password_hash, permissions_json, totp_recovery_hashes)
           VALUES (?, ?, ?, ?, ?, '[]')`,
          [
            normalizeUsername(d.username),
            normalizedEmail,
            d.displayName.trim(),
            hashPassword(d.password),
            JSON.stringify(cleanPerms),
          ]
        );
        for (const gid of d.groupIds) {
          await db.run(
            'INSERT OR IGNORE INTO user_group_members (group_id, user_id) VALUES (?, ?)',
            [gid, inserted.lastInsertRowid]
          );
        }
        res.status(201).json({ id: inserted.lastInsertRowid });
      } catch {
        res.status(409).json({ error: 'Ein Benutzer mit diesem Benutzernamen existiert bereits.' });
      }
    }
  );

  app.patch(
    '/api/v1/users/:id',
    requireAuth,
    requirePermission('users.manage'),
    async (req: AuthedRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        res.status(400).json({ error: 'Ungültige Benutzer-ID.' });
        return;
      }
      const schema = z.object({
        username: z
          .string()
          .trim()
          .refine((v) => isValidUsername(v), {
            message:
              'Benutzername muss 3–64 Zeichen lang sein und darf nur Buchstaben, Ziffern sowie . _ - enthalten.',
          })
          .optional(),
        email: z
          .string()
          .trim()
          .nullable()
          .optional()
          .refine((v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), {
            message: 'Bitte eine gültige E-Mail-Adresse eingeben oder leer lassen.',
          }),
        displayName: z.string().min(2).max(120).optional(),
        isActive: z.boolean().optional(),
        permissions: z.array(z.string()).optional(),
        groupIds: z.array(z.number().int()).optional(),
        newPassword: z.string().min(8).max(128).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Ungültige Benutzeränderungen.' });
        return;
      }
      const current = await db.get<Record<string, unknown>>('SELECT * FROM users WHERE id = ?', [id]);
      if (!current) {
        res.status(404).json({ error: 'Benutzer nicht gefunden.' });
        return;
      }
      const d = parsed.data;
      if (id === req.user!.id && d.isActive === false) {
        res.status(400).json({ error: 'Das eigene Benutzerkonto kann nicht deaktiviert werden.' });
        return;
      }

      const nextDirectPermsList =
        d.permissions !== undefined
          ? d.permissions.filter((p) => (ALL_PERMISSIONS as readonly string[]).includes(p))
          : (JSON.parse(String(current.permissions_json || '[]')) as string[]);

      // Prevent the current user from locking themselves out of user administration
      if (id === req.user!.id && (d.permissions !== undefined || d.groupIds !== undefined)) {
        const nextGroupIds =
          d.groupIds ??
          (
            await db.query<{ group_id: number }>(
              'SELECT group_id FROM user_group_members WHERE user_id = ?',
              [id]
            )
          ).map((g) => g.group_id);

        const effectiveCheck = new Set<string>(nextDirectPermsList);
        if (nextGroupIds.length > 0) {
          const allG = await db.query<{ id: number; permissions_json: string }>(
            'SELECT id, permissions_json FROM user_groups'
          );
          for (const g of allG) {
            if (!nextGroupIds.includes(g.id)) continue;
            try {
              for (const p of JSON.parse(g.permissions_json || '[]') as string[]) {
                effectiveCheck.add(p);
              }
            } catch {
              // ignore
            }
          }
        }
        if (!effectiveCheck.has('users.manage')) {
          res.status(400).json({
            error:
              'Sie können sich die Berechtigung „Benutzer verwalten“ nicht selbst entziehen (Aussperrschutz).',
          });
          return;
        }
      }

      const nextUsername = d.username ? normalizeUsername(d.username) : String(current.username);
      const nextEmail =
        d.email !== undefined
          ? d.email && d.email.trim()
            ? d.email.trim().toLowerCase()
            : null
          : (current.email as string | null);

      try {
        await db.run(
          `UPDATE users SET
            username = ?, email = ?, display_name = ?, is_active = ?, permissions_json = ?, password_hash = ?
           WHERE id = ?`,
          [
            nextUsername,
            nextEmail,
            d.displayName?.trim() ?? current.display_name,
            d.isActive !== undefined ? (d.isActive ? 1 : 0) : current.is_active,
            JSON.stringify(nextDirectPermsList),
            d.newPassword ? hashPassword(d.newPassword) : current.password_hash,
            id,
          ]
        );
      } catch {
        res.status(409).json({ error: 'Dieser Benutzername ist bereits vergeben.' });
        return;
      }

      if (d.groupIds) {
        await db.run('DELETE FROM user_group_members WHERE user_id = ?', [id]);
        for (const gid of d.groupIds) {
          await db.run(
            'INSERT OR IGNORE INTO user_group_members (group_id, user_id) VALUES (?, ?)',
            [gid, id]
          );
        }
      }
      res.json({ ok: true });
    }
  );

  app.delete(
    '/api/v1/users/:id',
    requireAuth,
    requirePermission('users.manage'),
    async (req: AuthedRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id === req.user!.id) {
        res.status(400).json({ error: 'Eigenes Konto oder ungültige ID kann nicht gelöscht werden.' });
        return;
      }
      await db.run('DELETE FROM users WHERE id = ?', [id]);
      res.json({ ok: true });
    }
  );

  app.get(
    '/api/v1/users/:id/ownership-summary',
    requireAuth,
    requirePermission('users.manage'),
    requireAnyPermission(['documents.manage_all', 'documents.assign']),
    async (req: AuthedRequest, res) => {
      try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) {
          res.status(400).json({ error: 'Ungültige Benutzer-ID.' });
          return;
        }
        const summary = await getUserOwnershipSummary(db, id);
        if (!summary) {
          res.status(404).json({ error: 'Benutzer nicht gefunden.' });
          return;
        }
        res.json({ summary });
      } catch (err: unknown) {
        console.error('Ownership summary error:', err);
        res.status(500).json({ error: 'Bestandsübersicht konnte nicht geladen werden.' });
      }
    }
  );

  app.post(
    '/api/v1/users/transfer-ownership',
    requireAuth,
    requirePermission('users.manage'),
    requireAnyPermission(['documents.manage_all', 'documents.assign']),
    async (req: AuthedRequest, res) => {
      try {
        const schema = z.object({
          sourceUserId: z.coerce.number().int().positive(),
          targetUserId: z.coerce.number().int().positive(),
          includeTrashedDocuments: z.boolean().optional().default(true),
          includeEmailAccounts: z.boolean().optional().default(false),
          includeCalendarSyncSources: z.boolean().optional().default(false),
          transferDirectShares: z.boolean().optional().default(true),
          transferTaxonomyLinks: z.boolean().optional().default(true),
          deactivateSourceUser: z.boolean().optional().default(false),
        });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Ungültige Parameter für den Besitzer-Umzug.' });
          return;
        }

        const data = parsed.data;
        if (data.sourceUserId === data.targetUserId) {
          res.status(400).json({
            error: 'Bisheriger und neuer Besitzer müssen unterschiedliche Benutzer sein.',
          });
          return;
        }

        if (data.deactivateSourceUser && data.sourceUserId === req.user!.id) {
          res.status(400).json({
            error: 'Das eigene angemeldete Benutzerkonto kann beim Umzug nicht gesperrt werden.',
          });
          return;
        }

        if (
          data.includeEmailAccounts &&
          !hasAnyPermission(req.user!, ['settings.manage', 'documents.manage_all'])
        ) {
          res.status(403).json({
            error: 'Nur Administratoren dürfen E-Mail-Postfächer auf einen anderen Benutzer übertragen.',
          });
          return;
        }

        const report = await executeOwnershipTransfer(db, data);
        res.json({ ok: true, report });
      } catch (err: unknown) {
        const msg =
          err instanceof Error ? err.message : 'Besitzer-Umzug konnte nicht durchgeführt werden.';
        res.status(400).json({ error: msg });
      }
    }
  );

  app.get(
    '/api/v1/groups',
    requireAuth,
    requireAnyPermission([
      'groups.manage',
      'users.manage',
      'documents.share',
      'documents.assign',
      'documents.manage_all',
      'settings.manage',
    ]),
    async (req: AuthedRequest, res) => {
      const canSeeDetails = hasAnyPermission(req.user!, ['groups.manage', 'users.manage']);
      const groups = await db.query<{
        id: number;
        name: string;
        description: string;
        permissions_json: string;
        created_at: string;
      }>('SELECT * FROM user_groups ORDER BY name ASC');

      if (!canSeeDetails) {
        res.json({
          groups: groups.map((g) => ({
            id: g.id,
            name: g.name,
            description: '',
            permissions: [],
            member_ids: [],
            created_at: '',
          })),
        });
        return;
      }

      const members = await db.query<{ group_id: number; user_id: number }>(
        'SELECT group_id, user_id FROM user_group_members'
      );
      const map = new Map<number, number[]>();
      for (const m of members) {
        const list = map.get(m.group_id) || [];
        list.push(m.user_id);
        map.set(m.group_id, list);
      }
      res.json({
        groups: groups.map((g) => ({
          id: g.id,
          name: g.name,
          description: g.description,
          permissions: JSON.parse(g.permissions_json || '[]'),
          member_ids: map.get(g.id) || [],
          created_at: g.created_at,
        })),
      });
    }
  );

  app.post(
    '/api/v1/groups',
    requireAuth,
    requirePermission('groups.manage'),
    async (req, res) => {
      const schema = z.object({
        name: z.string().min(2).max(120),
        description: z.string().max(400).optional().default(''),
        permissions: z.array(z.string()).optional().default([]),
        memberIds: z.array(z.number().int()).optional().default([]),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Gruppenname erforderlich.' });
        return;
      }
      const cleanPerms = parsed.data.permissions.filter((p) =>
        (ALL_PERMISSIONS as readonly string[]).includes(p)
      );
      try {
        const r = await db.run(
          'INSERT INTO user_groups (name, description, permissions_json) VALUES (?, ?, ?)',
          [parsed.data.name.trim(), parsed.data.description.trim(), JSON.stringify(cleanPerms)]
        );
        for (const uid of parsed.data.memberIds) {
          await db.run(
            'INSERT OR IGNORE INTO user_group_members (group_id, user_id) VALUES (?, ?)',
            [r.lastInsertRowid, uid]
          );
        }
        res.status(201).json({ id: r.lastInsertRowid });
      } catch {
        res.status(409).json({ error: 'Eine Gruppe mit diesem Namen existiert bereits.' });
      }
    }
  );

  app.patch(
    '/api/v1/groups/:id',
    requireAuth,
    requirePermission('groups.manage'),
    async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        res.status(400).json({ error: 'Ungültige Gruppen-ID.' });
        return;
      }
      const schema = z.object({
        name: z.string().min(2).max(120).optional(),
        description: z.string().max(400).optional(),
        permissions: z.array(z.string()).optional(),
        memberIds: z.array(z.number().int()).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Ungültige Gruppenänderungen.' });
        return;
      }
      const current = await db.get<Record<string, unknown>>(
        'SELECT * FROM user_groups WHERE id = ?',
        [id]
      );
      if (!current) {
        res.status(404).json({ error: 'Gruppe nicht gefunden.' });
        return;
      }
      const d = parsed.data;
      const perms =
        d.permissions !== undefined
          ? JSON.stringify(
              d.permissions.filter((p) => (ALL_PERMISSIONS as readonly string[]).includes(p))
            )
          : current.permissions_json;
      await db.run(
        'UPDATE user_groups SET name = ?, description = ?, permissions_json = ? WHERE id = ?',
        [d.name ?? current.name, d.description ?? current.description, perms, id]
      );
      if (d.memberIds) {
        await db.run('DELETE FROM user_group_members WHERE group_id = ?', [id]);
        for (const uid of d.memberIds) {
          await db.run(
            'INSERT OR IGNORE INTO user_group_members (group_id, user_id) VALUES (?, ?)',
            [id, uid]
          );
        }
      }
      res.json({ ok: true });
    }
  );

  app.delete(
    '/api/v1/groups/:id',
    requireAuth,
    requirePermission('groups.manage'),
    async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        res.status(400).json({ error: 'Ungültige Gruppen-ID.' });
        return;
      }
      await db.run('DELETE FROM user_groups WHERE id = ?', [id]);
      res.json({ ok: true });
    }
  );

  // =========================================================================
  // System Settings, AI Config & SQLite / MariaDB Architecture Exports
  // =========================================================================

  app.get('/api/v1/system/settings', requireAuth, async (req: AuthedRequest, res) => {
    const canManageSettings = hasPermission(req.user!, 'settings.manage');
    const canManageAi = hasPermission(req.user!, 'ai.manage');
    const ai = await getAiRuntimeStatus(db);
    const maxUploadMb = await getEffectiveMaxUploadMb(db);

    // Non-admin users only receive whether AI features are enabled & upload limit — no internal DB/host/URL details
    if (!canManageSettings && !canManageAi) {
      res.json({
        restricted: true,
        maxUploadMb,
        ai: {
          enabled: ai.enabled,
          provider: ai.enabled ? ai.provider : 'unconfigured',
          llmModel: '',
          embeddingModel: '',
          openaiBaseUrlConfigured: false,
          autoCategorize: ai.autoCategorize,
          autoCalendarExtract: ai.autoCalendarExtract,
          autoEmbed: ai.autoEmbed,
          ocrFallbackOnEmpty: ai.ocrFallbackOnEmpty,
        },
      });
      return;
    }

    const settings = await getSettingMap(db);
    const envLocks = getAllEnvLocks();
    const emailLedger = canManageSettings ? await getEmailLedgerStats(db) : undefined;
    const trash = canManageSettings ? await getTrashStats(db) : undefined;
    const storage = canManageSettings ? getStoragePublicStatus() : undefined;
    const secretVault = getSecretVaultStatus();
    const localLogin = canManageSettings ? resolveLocalLoginPolicyFromSettings(settings) : undefined;
    res.json({
      maxUploadMb,
      db: canManageSettings ? getDatabasePublicStatus() : undefined,
      storage,
      secretVault,
      localLogin,
      emailLedger,
      trash,
      ai,
      envLocks,
      settings: {
        ai_enabled: settings.ai_enabled !== 'false',
        ai_auto_categorize: settings.ai_auto_categorize !== 'false',
        ai_auto_calendar: settings.ai_auto_calendar !== 'false',
        ai_auto_embed: settings.ai_auto_embed !== 'false',
        ai_ocr_fallback: settings.ai_ocr_fallback !== 'false',
        ai_prefer_provider:
          settings.ai_prefer_provider === 'ollama' ||
          settings.ai_prefer_provider === 'openai-compatible'
            ? settings.ai_prefer_provider
            : 'auto',
        ai_prefer_llm_provider: ai.preferLlmProvider,
        ai_prefer_embedding_provider: ai.preferEmbeddingProvider,
        ai_fallback_on_error: ai.fallbackEnabled,
        ocr_language: resolveEffectiveAppSetting('OCR_LANGUAGE', settings).value,
        openai_api_base_url: resolveEffectiveAppSetting('OPENAI_API_BASE_URL', settings).value,
        openai_llm_model: resolveEffectiveAppSetting('OPENAI_LLM_MODEL', settings).value,
        openai_embedding_model: resolveEffectiveAppSetting('OPENAI_EMBEDDING_MODEL', settings).value,
        openai_context_max_tokens: ai.openaiLimits.contextMaxTokens,
        openai_max_output_tokens: ai.openaiLimits.maxOutputTokens,
        openai_embedding_max_tokens: ai.openaiLimits.embeddingMaxTokens,
        ollama_api_base_url: resolveEffectiveAppSetting('OLLAMA_API_BASE_URL', settings).value,
        ollama_llm_model: resolveEffectiveAppSetting('OLLAMA_LLM_MODEL', settings).value,
        ollama_embedding_model: resolveEffectiveAppSetting('OLLAMA_EMBEDDING_MODEL', settings).value,
        ollama_context_max_tokens: ai.ollamaLimits.contextMaxTokens,
        ollama_max_output_tokens: ai.ollamaLimits.maxOutputTokens,
        ollama_embedding_max_tokens: ai.ollamaLimits.embeddingMaxTokens,
        ai_context_max_tokens: ai.contextMaxTokens,
        ai_max_output_tokens: ai.maxOutputTokens,
        ai_embedding_max_tokens: ai.embeddingMaxTokens,
        ai_truncate_strategy: ai.truncateStrategy,
        app_url: canManageSettings ? resolveEffectiveAppSetting('APP_URL', settings).value : '',
        max_upload_mb: parseMaxUploadMb(resolveEffectiveAppSetting('MAX_UPLOAD_MB', settings).value),
        auth_local_login_enabled: localLogin?.enabled,
        email_ledger_retention_days: canManageSettings
          ? parseEmailLedgerRetentionDays(
              resolveEffectiveAppSetting('EMAIL_LEDGER_RETENTION_DAYS', settings).value
            )
          : undefined,
        trash_retention_days: canManageSettings
          ? parseTrashRetentionDays(
              resolveEffectiveAppSetting('TRASH_RETENTION_DAYS', settings).value
            )
          : undefined,
      },
    });
  });

  app.post(
    '/api/v1/system/ai/test',
    requireAuth,
    requireAnyPermission(['settings.manage', 'ai.manage']),
    async (req, res) => {
      const schema = z.object({
        provider: z.enum(['openai-compatible', 'ollama']),
        baseUrl: z.string().max(500).optional(),
        apiKey: z.string().max(1024).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Ungültige Parameter für den KI-Verbindungstest.' });
        return;
      }
      try {
        const result = await testAiApiConnection(
          db,
          parsed.data.provider,
          parsed.data.baseUrl,
          parsed.data.apiKey
        );
        res.json(result);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Verbindungstest fehlgeschlagen.';
        res.status(400).json({ error: msg });
      }
    }
  );

  app.get(
    '/api/v1/system/variables',
    requireAuth,
    requirePermission('settings.manage'),
    async (_req, res) => {
      const variables = await getSystemVariablesSnapshot(db);
      res.json({ variables, secretVault: getSecretVaultStatus() });
    }
  );

  app.patch(
    '/api/v1/system/variables',
    requireAuth,
    requirePermission('settings.manage'),
    async (req, res) => {
      const schema = z.object({
        values: z.record(z.string(), z.union([z.string(), z.boolean(), z.number(), z.null()])),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Ungültige Systemvariablen-Nutzdaten.' });
        return;
      }
      try {
        const result = await updateSystemVariables(db, parsed.data.values);
        const ai = await getAiRuntimeStatus(db);
        res.json({
          ok: true,
          variables: result.variables,
          skippedEnvLocked: result.skippedEnvLocked,
          dbSwitched: result.dbSwitched,
          db: getDatabasePublicStatus(),
          storage: getStoragePublicStatus(),
          secretVault: getSecretVaultStatus(),
          ai,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Systemvariablen konnten nicht gespeichert werden.';
        res.status(400).json({ error: msg });
      }
    }
  );

  app.post(
    '/api/v1/system/database/test',
    requireAuth,
    requirePermission('settings.manage'),
    async (req, res) => {
      const schema = z.object({
        host: z.string().min(1),
        port: z.coerce.number().int().min(1).max(65535).default(3306),
        user: z.string().min(1),
        password: z.string().optional(),
        database: z.string().min(1).default('archivium'),
        ssl: z.boolean().optional().default(false),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Bitte gültige MariaDB-Verbindungsdaten angeben.' });
        return;
      }
      try {
        const result = await testMariaDbConnection(
          {
            host: parsed.data.host,
            port: parsed.data.port,
            user: parsed.data.user,
            database: parsed.data.database,
            ssl: parsed.data.ssl,
          },
          parsed.data.password
        );
        res.json(result);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Verbindung fehlgeschlagen.';
        res.status(400).json({ error: `MariaDB-Verbindungstest fehlgeschlagen: ${msg}` });
      }
    }
  );

  async function preserveSessionAfterDbSwitch(req: AuthedRequest, targetDb: DbAdapter): Promise<void> {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ') || !req.user?.username) return;
      const rawToken = authHeader.slice('Bearer '.length).trim();
      if (!rawToken) return;
      const tokenHash = hashToken(rawToken);
      const targetUser = await targetDb.get<{ id: number }>(
        'SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND is_active = 1',
        [req.user.username]
      );
      if (!targetUser) return;
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      await targetDb.run(
        `INSERT OR IGNORE INTO sessions (user_id, token_hash, pending_2fa, expires_at) VALUES (?, ?, 0, ?)`,
        [Number(targetUser.id), tokenHash, expiresAt]
      );
    } catch (err) {
      console.warn('Could not mirror active session into switched database:', err);
    }
  }

  app.post(
    '/api/v1/system/database/configure',
    requireAuth,
    requirePermission('settings.manage'),
    async (req: AuthedRequest, res) => {
      const schema = z.object({
        host: z.string().min(1),
        port: z.coerce.number().int().min(1).max(65535).default(3306),
        user: z.string().min(1),
        password: z.string().optional(),
        database: z.string().min(1).default('archivium'),
        ssl: z.boolean().optional().default(false),
        switchNow: z.boolean().optional().default(false),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Bitte gültige MariaDB-Verbindungsdaten angeben.' });
        return;
      }
      try {
        const mariaCfg = {
          host: parsed.data.host,
          port: parsed.data.port,
          user: parsed.data.user,
          database: parsed.data.database,
          ssl: parsed.data.ssl,
        };
        const status = parsed.data.switchNow
          ? await switchActiveDatabase({
              driver: 'mariadb',
              mariadb: mariaCfg,
              mariadbPassword: parsed.data.password,
            })
          : saveMariaDbProfileOnly(mariaCfg, parsed.data.password);
        if (parsed.data.switchNow) {
          await hydrateStorageSecretsFromDb(db);
          await preserveSessionAfterDbSwitch(req, db);
        }
        res.json({ ok: true, db: status });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Speichern fehlgeschlagen.';
        res.status(400).json({ error: msg });
      }
    }
  );

  app.post(
    '/api/v1/system/database/switch',
    requireAuth,
    requirePermission('settings.manage'),
    async (req: AuthedRequest, res) => {
      const schema = z.object({
        driver: z.enum(['sqlite', 'mariadb']),
        sqliteFilename: z.string().max(120).optional(),
        mariadb: z
          .object({
            host: z.string().min(1),
            port: z.coerce.number().int().min(1).max(65535).default(3306),
            user: z.string().min(1),
            database: z.string().min(1).default('archivium'),
            ssl: z.boolean().optional().default(false),
          })
          .optional(),
        mariadbPassword: z.string().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Ungültiger Datenbank-Treiber.' });
        return;
      }
      try {
        const status = await switchActiveDatabase({
          driver: parsed.data.driver,
          sqliteFilename: parsed.data.sqliteFilename,
          mariadb: parsed.data.mariadb,
          mariadbPassword: parsed.data.mariadbPassword,
        });
        await hydrateStorageSecretsFromDb(db);
        await preserveSessionAfterDbSwitch(req, db);
        res.json({ ok: true, db: status });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Umschalten fehlgeschlagen.';
        res.status(400).json({ error: `Wechsel auf ${parsed.data.driver} fehlgeschlagen: ${msg}` });
      }
    }
  );

  app.post(
    '/api/v1/system/database/convert',
    requireAuth,
    requirePermission('settings.manage'),
    async (req: AuthedRequest, res) => {
      const schema = z.object({
        direction: z.enum(['sqlite_to_mariadb', 'mariadb_to_sqlite']),
        mariadb: z
          .object({
            host: z.string().min(1),
            port: z.coerce.number().int().min(1).max(65535).default(3306),
            user: z.string().min(1),
            database: z.string().min(1).default('archivium'),
            ssl: z.boolean().optional().default(false),
          })
          .optional(),
        mariadbPassword: z.string().optional(),
        sqliteFilename: z.string().max(120).optional(),
        truncateTarget: z.boolean().optional().default(true),
        switchAfterConvert: z.boolean().optional().default(true),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Ungültige Konvertierungsparameter.' });
        return;
      }
      try {
        const report = await convertDatabase(parsed.data);
        if (parsed.data.switchAfterConvert) {
          await hydrateStorageSecretsFromDb(db);
          await preserveSessionAfterDbSwitch(req, db);
        }
        res.json({ ok: true, report });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Konvertierung fehlgeschlagen.';
        res.status(400).json({ error: `Datenbank-Konvertierung fehlgeschlagen: ${msg}` });
      }
    }
  );

  // =========================================================================
  // External Document Storage (Local, S3/MinIO/Hetzner, WebDAV — AES-256-GCM)
  // =========================================================================

  app.post(
    '/api/v1/system/storage/generate-key',
    requireAuth,
    requirePermission('settings.manage'),
    (_req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ keyHex: generateStorageEncryptionKeyHex() });
    }
  );

  app.post(
    '/api/v1/system/storage/test',
    requireAuth,
    requirePermission('settings.manage'),
    async (req, res) => {
      const schema = z.object({
        driver: z.enum(['local', 's3', 'webdav']),
        s3: z
          .object({
            endpoint: z.string().max(500).optional(),
            region: z.string().max(64).optional(),
            bucket: z.string().max(128).optional(),
            prefix: z.string().max(180).optional(),
            accessKeyId: z.string().max(256).optional(),
            forcePathStyle: z.boolean().optional(),
          })
          .optional(),
        s3SecretKey: z.string().max(512).optional(),
        webdav: z
          .object({
            baseUrl: z.string().max(500).optional(),
            username: z.string().max(256).optional(),
            prefix: z.string().max(180).optional(),
          })
          .optional(),
        webdavPassword: z.string().max(512).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Ungültige Speicher-Testparameter.' });
        return;
      }
      try {
        const result = await testStorageConnection(parsed.data);
        res.json(result);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Speicher-Verbindungstest fehlgeschlagen.';
        res.status(400).json({ error: msg });
      }
    }
  );

  app.post(
    '/api/v1/system/storage/configure',
    requireAuth,
    requirePermission('settings.manage'),
    async (req, res) => {
      const schema = z.object({
        driver: z.enum(['local', 's3', 'webdav']).optional(),
        s3: z
          .object({
            endpoint: z.string().max(500).optional(),
            region: z.string().max(64).optional(),
            bucket: z.string().max(128).optional(),
            prefix: z.string().max(180).optional(),
            accessKeyId: z.string().max(256).optional(),
            forcePathStyle: z.boolean().optional(),
          })
          .optional(),
        s3SecretKey: z.string().max(512).optional(),
        webdav: z
          .object({
            baseUrl: z.string().max(500).optional(),
            username: z.string().max(256).optional(),
            prefix: z.string().max(180).optional(),
          })
          .optional(),
        webdavPassword: z.string().max(512).optional(),
        verifyBeforeActivate: z.boolean().optional().default(false),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Ungültige Speicher-Konfiguration.' });
        return;
      }

      try {
        const current = loadPersistedStorageConfig();
        const locks = getStorageEnvLocks();
        const data = parsed.data;

        const nextDriver: StorageDriver =
          data.driver && !locks.STORAGE_DRIVER ? data.driver : current.driver;

        const nextCfg = {
          driver: nextDriver,
          s3: {
            endpoint:
              data.s3?.endpoint !== undefined && !locks.STORAGE_S3_ENDPOINT
                ? data.s3.endpoint
                : current.s3.endpoint,
            region:
              data.s3?.region !== undefined && !locks.STORAGE_S3_REGION
                ? data.s3.region
                : current.s3.region,
            bucket:
              data.s3?.bucket !== undefined && !locks.STORAGE_S3_BUCKET
                ? data.s3.bucket
                : current.s3.bucket,
            prefix:
              data.s3?.prefix !== undefined && !locks.STORAGE_S3_PREFIX
                ? data.s3.prefix
                : current.s3.prefix,
            accessKeyId:
              data.s3?.accessKeyId !== undefined && !locks.STORAGE_S3_ACCESS_KEY
                ? data.s3.accessKeyId
                : current.s3.accessKeyId,
            forcePathStyle:
              data.s3?.forcePathStyle !== undefined && !locks.STORAGE_S3_FORCE_PATH_STYLE
                ? data.s3.forcePathStyle
                : current.s3.forcePathStyle,
          },
          webdav: {
            baseUrl:
              data.webdav?.baseUrl !== undefined && !locks.STORAGE_WEBDAV_URL
                ? data.webdav.baseUrl
                : current.webdav.baseUrl,
            username:
              data.webdav?.username !== undefined && !locks.STORAGE_WEBDAV_USERNAME
                ? data.webdav.username
                : current.webdav.username,
            prefix:
              data.webdav?.prefix !== undefined && !locks.STORAGE_WEBDAV_PREFIX
                ? data.webdav.prefix
                : current.webdav.prefix,
          },
        };

        // Enforce AES-256 encryption key via server ENV & valid endpoint before activating external storage
        if (nextDriver !== 'local') {
          const envKey = (process.env.STORAGE_ENCRYPTION_KEY || '').trim();
          deriveMasterKey32(envKey);
          if (data.verifyBeforeActivate) {
            await testStorageConnection({
              driver: nextDriver,
              s3: nextCfg.s3,
              s3SecretKey: data.s3SecretKey,
              webdav: nextCfg.webdav,
              webdavPassword: data.webdavPassword,
            });
          }
        }

        // Persist connection secrets AES-256-GCM encrypted in the database (and load into runtime memory)
        await saveStorageSecretsToDb(db, {
          s3SecretKey:
            data.s3SecretKey && data.s3SecretKey.length > 0 && !locks.STORAGE_S3_SECRET_KEY
              ? data.s3SecretKey
              : undefined,
          webdavPassword:
            data.webdavPassword &&
            data.webdavPassword.length > 0 &&
            !locks.STORAGE_WEBDAV_PASSWORD
              ? data.webdavPassword
              : undefined,
        });

        savePersistedStorageConfig(nextCfg);
        res.json({ ok: true, storage: getStoragePublicStatus() });
      } catch (err: unknown) {
        const msg =
          err instanceof Error ? err.message : 'Speicher-Konfiguration konnte nicht gespeichert werden.';
        res.status(400).json({ error: msg });
      }
    }
  );

  app.post(
    '/api/v1/system/storage/migrate',
    requireAuth,
    requirePermission('settings.manage'),
    async (req, res) => {
      const schema = z.object({
        direction: z.enum(['local_to_remote', 'remote_to_local']),
        remoteDriver: z.enum(['s3', 'webdav']).optional(),
        removeSourceAfterVerify: z.boolean().optional().default(false),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Ungültige Migrationsparameter.' });
        return;
      }
      try {
        const report = await migrateStorageFiles(db, parsed.data);
        res.json({ ok: true, report, storage: getStoragePublicStatus() });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Dateimigration fehlgeschlagen.';
        res.status(400).json({ error: msg });
      }
    }
  );

  // ===========================================================================
  // ADMIN LOCAL FOLDER IMPORT (strict permission validation + import & delete)
  // ===========================================================================
  let localImportRunning = false;

  app.get(
    '/api/v1/system/local-import/status',
    requireAuth,
    requirePermission('settings.manage'),
    requirePermission('documents.manage_all'),
    async (_req, res) => {
      try {
        const maxUploadBytes = await getEffectiveMaxUploadBytes(db);
        const inspection = await inspectLocalImportDirectory(db, {
          allowedExtensions: ALLOWED_EXTENSIONS,
          maxFileBytes: maxUploadBytes,
          ensureDefaultDir: true,
        });
        res.json({ inspection });
      } catch (err: unknown) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Status des lokalen Import-Ordners konnte nicht ermittelt werden.';
        res.status(500).json({ error: msg });
      }
    }
  );

  app.post(
    '/api/v1/system/local-import/configure',
    requireAuth,
    requirePermission('settings.manage'),
    requirePermission('documents.manage_all'),
    async (req, res) => {
      try {
        const schema = z.object({
          path: z.string().max(500),
        });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Ungültiger Pfad für den lokalen Import-Ordner.' });
          return;
        }

        if ((process.env.LOCAL_IMPORT_DIR || '').trim().length > 0) {
          res.status(409).json({
            error:
              'Der Import-Ordner ist über die Umgebungsvariable LOCAL_IMPORT_DIR fest vorgegeben und kann hier nicht überschrieben werden.',
          });
          return;
        }

        const trimmedPath = parsed.data.path.trim();
        if (trimmedPath.length > 0) {
          const check = validateLocalImportPath(trimmedPath);
          if (!check.ok) {
            res.status(400).json({ error: check.error });
            return;
          }
        }

        await saveConfiguredLocalImportDir(db, trimmedPath);
        const maxUploadBytes = await getEffectiveMaxUploadBytes(db);
        const inspection = await inspectLocalImportDirectory(db, {
          allowedExtensions: ALLOWED_EXTENSIONS,
          maxFileBytes: maxUploadBytes,
          ensureDefaultDir: true,
        });
        res.json({ ok: true, inspection });
      } catch (err: unknown) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Import-Ordner konnte nicht gespeichert werden.';
        res.status(500).json({ error: msg });
      }
    }
  );

  app.post(
    '/api/v1/system/local-import/run',
    requireAuth,
    requirePermission('settings.manage'),
    requirePermission('documents.manage_all'),
    async (req: AuthedRequest, res) => {
      if (localImportRunning) {
        res.status(409).json({
          error: 'Ein lokaler Ordner-Import läuft bereits. Bitte warten Sie, bis dieser abgeschlossen ist.',
        });
        return;
      }

      const schema = z.object({
        ownerId: z.coerce.number().int().positive(),
        runAi: z.boolean().optional().default(true),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Bitte wählen Sie einen gültigen Besitzer für die Dokumente aus.' });
        return;
      }

      localImportRunning = true;
      try {
        const ownerRow = await db.get<{
          id: number;
          username: string;
          display_name: string;
          is_active: number;
        }>('SELECT id, username, display_name, is_active FROM users WHERE id = ?', [
          parsed.data.ownerId,
        ]);
        if (!ownerRow || !ownerRow.is_active) {
          res.status(400).json({
            error: 'Der ausgewählte Besitzer existiert nicht oder ist deaktiviert.',
          });
          return;
        }

        const maxUploadBytes = await getEffectiveMaxUploadBytes(db);
        const inspection = await inspectLocalImportDirectory(db, {
          allowedExtensions: ALLOWED_EXTENSIONS,
          maxFileBytes: maxUploadBytes,
          ensureDefaultDir: true,
        });

        // Strict permission gate: block completely and warn if ANY permission issue exists
        if (!inspection.permissionsOk) {
          res.status(422).json({
            error:
              'Import aus Sicherheitsgründen blockiert: Die Berechtigungen des Import-Ordners oder einzelner Dateien sind fehlerhaft. Es wurden keine Dateien importiert oder gelöscht.',
            permissionBlocked: true,
            inspection,
          });
          return;
        }

        const importableFiles = inspection.files.filter(
          (f) =>
            f.supported &&
            !f.oversized &&
            !f.isSymlink &&
            f.size > 0 &&
            f.readable &&
            f.deletable &&
            f.permissionIssues.length === 0
        );
        const skippedCount = inspection.files.length - importableFiles.length;

        const imported: Array<{
          id: number;
          asn: string;
          title: string;
          originalFilename: string;
          deletedSource: boolean;
          pdfPasswordRequired: boolean;
        }> = [];
        const errors: string[] = [];
        let deletedCount = 0;

        for (const entry of importableFiles) {
          const resolvedEntry = await resolveSafeImportFilePath(
            inspection.resolvedPath,
            entry.name
          );
          if (!resolvedEntry.ok) {
            errors.push(resolvedEntry.error);
            continue;
          }
          const { fullPath, fileName } = resolvedEntry;

          let storedFilename: string | null = null;
          let insertedDocId: number | null = null;
          try {
            // Re-validate file right before read to prevent TOCTOU / symlink swap
            const liveStat = await fs.promises.lstat(fullPath);
            if (liveStat.isSymbolicLink() || !liveStat.isFile()) {
              errors.push(`„${entry.name}“ ist keine reguläre Datei und wurde übersprungen.`);
              continue;
            }
            if (liveStat.size <= 0 || liveStat.size > maxUploadBytes) {
              errors.push(`„${entry.name}“ hat eine unzulässige Dateigröße und wurde übersprungen.`);
              continue;
            }

            let fileBufferToStore: Buffer = await fs.promises.readFile(fullPath);
            if (fileBufferToStore.length === 0 || fileBufferToStore.length > maxUploadBytes) {
              errors.push(`„${entry.name}“ konnte aufgrund der Dateigröße nicht importiert werden.`);
              continue;
            }

            const originalFilename = fileName.replace(/[\r\n\0]/g, '').slice(0, 240);
            const magicMime = detectMimeFromMagicBytes(fileBufferToStore);
            let mimeType =
              magicMime || inferMimeFromFilename(originalFilename, 'application/octet-stream');
            const ext = path.extname(originalFilename).toLowerCase();
            const fallbackExt = inferExtFromMime(mimeType);
            let safeExt = ALLOWED_EXTENSIONS.has(ext)
              ? ext
              : ALLOWED_EXTENSIONS.has(fallbackExt)
                ? fallbackExt
                : '.bin';

            let pdfPasswordRequired = false;
            let initialVerificationNotes = '';
            if (isPdfBuffer(fileBufferToStore, mimeType, originalFilename)) {
              mimeType = 'application/pdf';
              safeExt = '.pdf';
              const pdfResult = await processIncomingPdfBuffer(db, fileBufferToStore, {
                oneTimePassword: null,
                autoTryUserId: ownerRow.id === req.user!.id ? req.user!.id : null,
              });
              if (pdfResult.status === 'unlocked') {
                fileBufferToStore = pdfResult.buffer;
                if (pdfResult.method === 'password_list') {
                  initialVerificationNotes = pdfResult.matchedLabel
                    ? `PDF-Passwortschutz beim Ordner-Import über persönliche Passwortliste („${pdfResult.matchedLabel}“) entfernt.`
                    : 'PDF-Passwortschutz beim Ordner-Import über persönliche Passwortliste entfernt.';
                } else {
                  initialVerificationNotes =
                    'PDF-Eigentümerbeschränkungen beim Ordner-Import automatisch entfernt.';
                }
              } else if (pdfResult.status === 'password_required') {
                pdfPasswordRequired = true;
                initialVerificationNotes =
                  'Dieses PDF ist passwortgeschützt. Öffnen Sie das Dokument, um das Passwort einmalig einzugeben oder Ihre persönliche Passwortliste anzuwenden.';
              }
            }

            const asn = await generateNextAsn(db);
            storedFilename = `${crypto.randomUUID()}${safeExt}`;
            const fileSize = fileBufferToStore.length;
            const checksum = crypto
              .createHash('sha256')
              .update(fileBufferToStore)
              .digest('hex')
              .slice(0, 16);
            const title = path.parse(originalFilename).name.slice(0, 300) || asn;
            const initialOcrStatus = pdfPasswordRequired ? 'password_required' : 'pending';

            await storeDocumentFile('uploads', storedFilename, fileBufferToStore);

            const inserted = await db.run(
              `INSERT INTO documents (
                archive_serial_number, title, original_filename, stored_filename, mime_type,
                file_size, checksum, owner_id, correspondent_id, document_type_id, document_date,
                ocr_raw_text, ocr_verified_text, ocr_status, ocr_verification_notes, ocr_confidence, ai_summary
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, '', '', ?, ?, 0, '')`,
              [
                asn,
                title,
                originalFilename,
                storedFilename,
                mimeType,
                fileSize,
                checksum,
                ownerRow.id,
                initialOcrStatus,
                initialVerificationNotes,
              ]
            );
            insertedDocId = inserted.lastInsertRowid;

            if (!pdfPasswordRequired) {
              await enqueueDocumentPipeline(db, insertedDocId, {
                hasFile: true,
                runAi: parsed.data.runAi,
              });
            }

            // Only delete source file AFTER storage + DB insert succeeded
            let deletedSource = false;
            try {
              await fs.promises.unlink(fullPath);
              deletedSource = true;
              deletedCount += 1;
            } catch (unlinkErr: unknown) {
              const uMsg =
                unlinkErr instanceof Error ? unlinkErr.message : 'Unbekannter Löschfehler.';
              errors.push(
                `„${entry.name}“ wurde als ${asn} importiert, aber die Quelldatei konnte nicht gelöscht werden: ${uMsg}`
              );
            }

            imported.push({
              id: insertedDocId,
              asn,
              title,
              originalFilename,
              deletedSource,
              pdfPasswordRequired,
            });
          } catch (fileErr: unknown) {
            if (storedFilename && !insertedDocId) {
              await deleteDocumentFile('uploads', storedFilename).catch(() => {});
            }
            const fMsg =
              fileErr instanceof Error ? fileErr.message : 'Unbekannter Importfehler.';
            errors.push(`„${entry.name}“ konnte nicht importiert werden (Quelldatei unverändert): ${fMsg}`);
          }
        }

        if (deletedCount > 0) {
          await cleanupEmptyImportSubdirectories(inspection.resolvedPath).catch(() => {});
        }

        const afterInspection = await inspectLocalImportDirectory(db, {
          allowedExtensions: ALLOWED_EXTENSIONS,
          maxFileBytes: maxUploadBytes,
          ensureDefaultDir: true,
        });

        res.json({
          ok: true,
          importedCount: imported.length,
          deletedCount,
          skippedCount,
          owner: {
            id: ownerRow.id,
            username: ownerRow.username,
            displayName: ownerRow.display_name,
          },
          imported,
          errors,
          inspection: afterInspection,
        });
      } catch (err: unknown) {
        const msg =
          err instanceof Error ? err.message : 'Lokaler Ordner-Import ist fehlgeschlagen.';
        res.status(500).json({ error: msg });
      } finally {
        localImportRunning = false;
      }
    }
  );

  app.patch(
    '/api/v1/system/settings',
    requireAuth,
    requireAnyPermission(['settings.manage', 'ai.manage']),
    async (req: AuthedRequest, res) => {
      const schema = z.object({
        ai_enabled: z.boolean().optional(),
        ai_auto_categorize: z.boolean().optional(),
        ai_auto_calendar: z.boolean().optional(),
        ai_auto_embed: z.boolean().optional(),
        ai_ocr_fallback: z.boolean().optional(),
        ai_prefer_provider: z.enum(['auto', 'openai-compatible', 'ollama']).optional(),
        ai_prefer_llm_provider: z.enum(['auto', 'openai-compatible', 'ollama']).optional(),
        ai_prefer_embedding_provider: z.enum(['auto', 'openai-compatible', 'ollama']).optional(),
        ai_fallback_on_error: z.boolean().optional(),
        ocr_language: z.string().min(2).max(32).optional(),
        openai_api_base_url: z.string().max(500).optional(),
        openai_api_key: z.string().max(1024).nullable().optional(),
        openai_llm_model: z.string().max(120).optional(),
        openai_embedding_model: z.string().max(120).optional(),
        openai_context_max_tokens: z.coerce.number().int().min(512).max(262144).optional(),
        openai_max_output_tokens: z.coerce.number().int().min(128).max(32768).optional(),
        openai_embedding_max_tokens: z.coerce.number().int().min(128).max(32768).optional(),
        ollama_api_base_url: z.string().max(500).optional(),
        ollama_api_key: z.string().max(1024).nullable().optional(),
        ollama_llm_model: z.string().max(120).optional(),
        ollama_embedding_model: z.string().max(120).optional(),
        ollama_context_max_tokens: z.coerce.number().int().min(512).max(262144).optional(),
        ollama_max_output_tokens: z.coerce.number().int().min(128).max(32768).optional(),
        ollama_embedding_max_tokens: z.coerce.number().int().min(128).max(32768).optional(),
        ai_context_max_tokens: z.coerce.number().int().min(512).max(262144).optional(),
        ai_max_output_tokens: z.coerce.number().int().min(128).max(32768).optional(),
        ai_embedding_max_tokens: z.coerce.number().int().min(128).max(32768).optional(),
        ai_truncate_strategy: z.enum(['head_tail', 'head']).optional(),
        email_ledger_retention_days: z.coerce
          .number()
          .int()
          .refine((v) => v === 0 || (v >= 7 && v <= 36500), {
            message: 'Speicherfrist muss 0 (für immer) oder zwischen 7 und 36500 Tagen liegen.',
          })
          .optional(),
        trash_retention_days: z.coerce
          .number()
          .int()
          .refine((v) => v === 0 || (v >= 1 && v <= 3650), {
            message:
              'Papierkorb-Aufbewahrungsdauer muss 0 (niemals automatisch löschen) oder zwischen 1 und 3650 Tagen liegen.',
          })
          .optional(),
        max_upload_mb: z.coerce
          .number()
          .int()
          .min(MIN_MAX_UPLOAD_MB)
          .max(MAX_MAX_UPLOAD_MB)
          .optional(),
        auth_local_login_enabled: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Ungültige Einstellungen.' });
        return;
      }

      if (
        parsed.data.max_upload_mb !== undefined &&
        !hasPermission(req.user!, 'settings.manage')
      ) {
        res.status(403).json({
          error: 'Nur Administratoren (settings.manage) dürfen das Upload-Limit ändern.',
        });
        return;
      }

      if (
        parsed.data.email_ledger_retention_days !== undefined &&
        !hasPermission(req.user!, 'settings.manage')
      ) {
        res.status(403).json({
          error: 'Nur Administratoren (settings.manage) dürfen die E-Mail-Speicherfrist ändern.',
        });
        return;
      }

      if (
        parsed.data.trash_retention_days !== undefined &&
        !hasPermission(req.user!, 'settings.manage')
      ) {
        res.status(403).json({
          error:
            'Nur Administratoren (settings.manage) dürfen die Papierkorb-Aufbewahrungsdauer ändern.',
        });
        return;
      }

      if (
        parsed.data.auth_local_login_enabled !== undefined &&
        !hasPermission(req.user!, 'settings.manage')
      ) {
        res.status(403).json({
          error: 'Nur Administratoren (settings.manage) dürfen den lokalen Login steuern.',
        });
        return;
      }

      const envLocks = getAllEnvLocks();
      const envKeyForSetting: Record<string, string> = {
        ocr_language: 'OCR_LANGUAGE',
        ai_prefer_llm_provider: 'AI_PREFER_LLM_PROVIDER',
        ai_prefer_embedding_provider: 'AI_PREFER_EMBEDDING_PROVIDER',
        ai_fallback_on_error: 'AI_FALLBACK_ON_ERROR',
        openai_api_base_url: 'OPENAI_API_BASE_URL',
        openai_api_key: 'OPENAI_API_KEY',
        openai_llm_model: 'OPENAI_LLM_MODEL',
        openai_embedding_model: 'OPENAI_EMBEDDING_MODEL',
        openai_context_max_tokens: 'OPENAI_CONTEXT_MAX_TOKENS',
        openai_max_output_tokens: 'OPENAI_MAX_OUTPUT_TOKENS',
        openai_embedding_max_tokens: 'OPENAI_EMBEDDING_MAX_TOKENS',
        ollama_api_base_url: 'OLLAMA_API_BASE_URL',
        ollama_api_key: 'OLLAMA_API_KEY',
        ollama_llm_model: 'OLLAMA_LLM_MODEL',
        ollama_embedding_model: 'OLLAMA_EMBEDDING_MODEL',
        ollama_context_max_tokens: 'OLLAMA_CONTEXT_MAX_TOKENS',
        ollama_max_output_tokens: 'OLLAMA_MAX_OUTPUT_TOKENS',
        ollama_embedding_max_tokens: 'OLLAMA_EMBEDDING_MAX_TOKENS',
        ai_context_max_tokens: 'AI_CONTEXT_MAX_TOKENS',
        ai_max_output_tokens: 'AI_MAX_OUTPUT_TOKENS',
        ai_embedding_max_tokens: 'AI_EMBEDDING_MAX_TOKENS',
        ai_truncate_strategy: 'AI_TRUNCATE_STRATEGY',
        email_ledger_retention_days: 'EMAIL_LEDGER_RETENTION_DAYS',
        trash_retention_days: 'TRASH_RETENTION_DAYS',
        max_upload_mb: 'MAX_UPLOAD_MB',
        auth_local_login_enabled: 'AUTH_LOCAL_LOGIN_ENABLED',
      };
      const skippedEnvLocked: string[] = [];

      try {
        for (const [k, v] of Object.entries(parsed.data)) {
          if (v === undefined) continue;
          const mappedEnv = envKeyForSetting[k];
          if (mappedEnv && envLocks[mappedEnv]) {
            skippedEnvLocked.push(mappedEnv);
            continue;
          }
          if (k === 'auth_local_login_enabled' && v === false) {
            const activeSso = await db.get<{ count: number }>(
              'SELECT COUNT(*) as count FROM sso_providers WHERE enabled = 1'
            );
            if ((activeSso?.count || 0) === 0) {
              res.status(400).json({
                error:
                  'Der lokale Login kann erst deaktiviert werden, wenn mindestens ein aktiver SSO-Anbieter konfiguriert ist.',
              });
              return;
            }
          }
          if (k === 'openai_api_key' || k === 'ollama_api_key') {
            const secretEnvKey = k === 'openai_api_key' ? 'OPENAI_API_KEY' : 'OLLAMA_API_KEY';
            if (v === null) {
              await setDbEncryptedAppSecret(db, secretEnvKey, null);
            } else {
              const trimmed = String(v).trim();
              if (trimmed.length > 0) {
                await setDbEncryptedAppSecret(db, secretEnvKey, trimmed);
              }
            }
            continue;
          }
          let strVal = String(v).trim();
          if ((k === 'openai_api_base_url' || k === 'ollama_api_base_url') && strVal.length > 0) {
            assertSafeExternalUrl(strVal);
            strVal = strVal.replace(/\/+$/, '');
          }
          if (k === 'ocr_language' && !/^[a-z]{3}(\+[a-z]{3}){0,4}$/.test(strVal)) {
            res.status(400).json({
              error: 'OCR-Sprache muss gültige ISO-Sprachcodes enthalten (z. B. deu+eng).',
            });
            return;
          }
          const existing = await db.get('SELECT key FROM app_settings WHERE key = ?', [k]);
          if (existing) {
            await db.run('UPDATE app_settings SET value = ? WHERE key = ?', [strVal, k]);
          } else {
            await db.run('INSERT INTO app_settings (key, value) VALUES (?, ?)', [k, strVal]);
          }
        }
      } catch (err: unknown) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Einstellungen konnten nicht gespeichert werden.',
        });
        return;
      }

      const ai = await getAiRuntimeStatus(db);
      const emailLedger = hasPermission(req.user!, 'settings.manage')
        ? await getEmailLedgerStats(db)
        : undefined;
      const trash = hasPermission(req.user!, 'settings.manage')
        ? await getTrashStats(db)
        : undefined;
      const localLogin = hasPermission(req.user!, 'settings.manage')
        ? await getLocalLoginPolicy(db)
        : undefined;
      res.json({
        ok: true,
        ai,
        emailLedger,
        trash,
        localLogin,
        secretVault: getSecretVaultStatus(),
        skippedEnvLocked,
      });
    }
  );

  app.post(
    '/api/v1/system/email-ledger/purge',
    requireAuth,
    requirePermission('settings.manage'),
    async (_req, res) => {
      try {
        const result = await purgeExpiredEmailLedgerEntries(db);
        const emailLedger = await getEmailLedgerStats(db);
        res.json({ ok: true, result, emailLedger });
      } catch (err: unknown) {
        const msg =
          err instanceof Error ? err.message : 'Bereinigung der E-Mail-Merkliste fehlgeschlagen.';
        res.status(500).json({ error: msg });
      }
    }
  );

  app.post(
    '/api/v1/system/trash/purge',
    requireAuth,
    requirePermission('settings.manage'),
    async (_req, res) => {
      try {
        const result = await purgeExpiredTrashDocuments(db);
        const trash = await getTrashStats(db);
        res.json({ ok: true, result, trash });
      } catch (err: unknown) {
        const msg =
          err instanceof Error ? err.message : 'Bereinigung des Papierkorbs fehlgeschlagen.';
        res.status(500).json({ error: msg });
      }
    }
  );

  app.get(
    '/api/v1/system/export/mariadb-schema',
    requireAuth,
    requirePermission('settings.manage'),
    (_req, res) => {
      res.setHeader('Content-Type', 'application/sql; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="archivium-mariadb-schema.sql"');
      res.send(getMariaDbSchemaSql());
    }
  );

  app.get(
    '/api/v1/system/export/mariadb-dump',
    requireAuth,
    requirePermission('settings.manage'),
    async (_req, res) => {
      const dump = await exportMariaDbMigrationDump(db);
      res.setHeader('Content-Type', 'application/sql; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="archivium-sqlite-zu-mariadb.sql"');
      res.send(dump);
    }
  );

  app.get(
    '/api/v1/system/export/sqlite-dump',
    requireAuth,
    requirePermission('settings.manage'),
    async (_req, res) => {
      const dump = await exportSqliteMigrationDump(db);
      res.setHeader('Content-Type', 'application/sql; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="archivium-mariadb-zu-sqlite.sql"');
      res.send(dump);
    }
  );

  app.get(
    '/api/v1/system/export/rust-starter',
    requireAuth,
    requirePermission('settings.manage'),
    (_req, res) => {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="archivium-rust-axum-starter.txt"');
      res.send(getRustBackendStarterBundle());
    }
  );

  // =========================================================================
  // Email Accounts (IMAP Auto-Ingestion & Automatic User Document Assignment)
  // =========================================================================

  const mailAccountSchema = z.object({
    name: z.string().trim().min(1, 'Bitte einen Namen für das Postfach angeben.').max(120),
    email_address: z.string().trim().max(255).optional().default(''),
    imap_host: z.string().trim().max(253).optional().default(''),
    imap_port: z.coerce.number().int().min(1).max(65535).default(993),
    imap_security: z.enum(['tls', 'starttls', 'none']).default('tls'),
    imap_username: z.string().trim().max(255).optional().default(''),
    password: z.string().max(512).optional(),
    folder: z.string().trim().min(1).max(2000).default('INBOX'),
    only_unread: z.boolean().default(true),
    sender_filter: z.string().trim().max(1000).optional().default(''),
    subject_filter: z.string().trim().max(1000).optional().default(''),
    attachment_only: z.boolean().default(true),
    save_matching_email_as_pdf: z.boolean().default(false),
    email_pdf_senders: z.string().trim().max(2000).optional().default(''),
    email_pdf_keywords: z.string().trim().max(1000).optional().default(''),
    post_action: z.enum(['mark_read', 'none', 'move_folder', 'delete']).default('mark_read'),
    move_to_folder: z.string().trim().max(255).optional().default(''),
    imap_tag: z.string().trim().max(64).optional().default(''),
    skip_imap_tags: z.string().trim().max(512).optional().default(''),
    auto_poll_minutes: z.coerce.number().int().min(0).max(10080).default(15),
    run_ai_pipeline: z.boolean().default(true),
    default_tag_id: z.number().int().positive().nullable().optional().default(null),
    enabled: z.boolean().default(true),
    owner_id: z.number().int().positive().optional(),
    managed_by_admin: z.boolean().optional(),
    locked_fields: z.array(z.string().max(64)).max(30).optional(),
  });

  function isMailAdmin(user: AuthUser): boolean {
    return hasPermission(user, 'settings.manage');
  }

  function canSelfConfigureMail(user: AuthUser): boolean {
    return hasPermission(user, 'mail.configure') || isMailAdmin(user);
  }

  function sanitizeLockedFieldsInput(raw: string[] | undefined, managedByAdmin: boolean): string[] {
    if (!managedByAdmin) return [];
    if (!raw) return ['*'];
    if (raw.includes('*')) return ['*'];
    const result: string[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
      if (LOCKABLE_MAIL_FIELD_SET.has(item) && !seen.has(item)) {
        seen.add(item);
        result.push(item);
      }
    }
    return result;
  }

  function findModifiedLockedMailField(
    existing: EmailAccountRow,
    incoming: z.infer<typeof mailAccountSchema>,
    lockedFields: string[],
    managedByAdmin: boolean
  ): string | null {
    if (!managedByAdmin || lockedFields.length === 0) return null;

    const checkField = (field: LockableMailField, changed: boolean): string | null => {
      if (isMailFieldLocked(lockedFields, managedByAdmin, field) && changed) {
        return MAIL_FIELD_LABELS_DE[field];
      }
      return null;
    };

    const checks: Array<string | null> = [
      checkField('name', incoming.name !== existing.name),
      checkField('email_address', (incoming.email_address || '') !== (existing.email_address || '')),
      checkField(
        'imap_host',
        (incoming.imap_host || '').toLowerCase() !== (existing.imap_host || '').toLowerCase()
      ),
      checkField('imap_port', Number(incoming.imap_port) !== Number(existing.imap_port)),
      checkField('imap_security', incoming.imap_security !== existing.imap_security),
      checkField('imap_username', (incoming.imap_username || '') !== (existing.imap_username || '')),
      checkField('password', typeof incoming.password === 'string' && incoming.password.length > 0),
      checkField('folder', serializeImapFolders(incoming.folder) !== serializeImapFolders(existing.folder)),
      checkField('only_unread', Boolean(incoming.only_unread) !== Boolean(existing.only_unread)),
      checkField('sender_filter', (incoming.sender_filter || '') !== (existing.sender_filter || '')),
      checkField('subject_filter', (incoming.subject_filter || '') !== (existing.subject_filter || '')),
      checkField(
        'attachment_only',
        Boolean(incoming.attachment_only) !== Boolean(existing.attachment_only)
      ),
      checkField(
        'save_matching_email_as_pdf',
        Boolean(incoming.save_matching_email_as_pdf) !== (existing.save_matching_email_as_pdf !== 0)
      ),
      checkField(
        'email_pdf_senders',
        (incoming.email_pdf_senders || '') !== (existing.email_pdf_senders || '')
      ),
      checkField(
        'email_pdf_keywords',
        (incoming.email_pdf_keywords || '') !== (existing.email_pdf_keywords || '')
      ),
      checkField('post_action', incoming.post_action !== existing.post_action),
      checkField('move_to_folder', (incoming.move_to_folder || '') !== (existing.move_to_folder || '')),
      checkField(
        'imap_tag',
        String(incoming.imap_tag || '').trim().replace(/^\\+/, '') !==
          String(existing.imap_tag || '').trim().replace(/^\\+/, '')
      ),
      checkField(
        'skip_imap_tags',
        String(incoming.skip_imap_tags || '')
          .split(/[,;\r\n]+/)
          .map((t) => t.trim().replace(/^\\+/, ''))
          .filter(Boolean)
          .join(', ') !==
          String(existing.skip_imap_tags || '')
            .split(/[,;\r\n]+/)
            .map((t) => t.trim().replace(/^\\+/, ''))
            .filter(Boolean)
            .join(', ')
      ),
      checkField(
        'auto_poll_minutes',
        Number(incoming.auto_poll_minutes) !== Number(existing.auto_poll_minutes)
      ),
      checkField(
        'run_ai_pipeline',
        Boolean(incoming.run_ai_pipeline) !== Boolean(existing.run_ai_pipeline)
      ),
      checkField(
        'default_tag_id',
        (incoming.default_tag_id ?? null) !==
          (existing.default_tag_id ? Number(existing.default_tag_id) : null)
      ),
      checkField('enabled', Boolean(incoming.enabled) !== Boolean(existing.enabled)),
    ];

    return checks.find((label): label is string => Boolean(label)) ?? null;
  }

  async function enrichMailAccounts(
    accounts: EmailAccountRow[],
    viewer: AuthUser
  ): Promise<Array<Record<string, unknown>>> {
    if (accounts.length === 0) return [];
    const ownerRows = await db.query<{
      id: number;
      username: string;
      display_name: string;
    }>('SELECT id, username, display_name FROM users');
    const ownerMap = new Map(ownerRows.map((u) => [u.id, u]));

    const tagRows = await db.query<{ id: number; name: string; color: string }>(
      'SELECT id, name, color FROM tags'
    );
    const tagMap = new Map(tagRows.map((t) => [t.id, t]));

    const processedRows = await db.query<{ account_id: number; cnt: number }>(
      'SELECT account_id, COUNT(*) as cnt FROM email_processed_messages GROUP BY account_id'
    );
    const processedCountMap = new Map(processedRows.map((r) => [Number(r.account_id), Number(r.cnt || 0)]));
    const globalDbImap = await getDbEncryptedAppSecret(db, 'IMAP_PASSWORD');
    const globalDbImapSet = Boolean(globalDbImap.value);

    const viewerIsAdmin = isMailAdmin(viewer);
    const viewerCanSelfConfig = canSelfConfigureMail(viewer);

    return accounts.map((acc) => {
      const pwState = hasMailAccountPassword(acc, globalDbImapSet);
      const owner = ownerMap.get(acc.owner_id);
      const createdByAdmin = acc.created_by_admin_id ? ownerMap.get(acc.created_by_admin_id) : null;
      const tag = acc.default_tag_id ? tagMap.get(acc.default_tag_id) : null;

      const managedByAdmin = Boolean(acc.managed_by_admin);
      const lockedFields = parseLockedMailFields(acc.locked_fields_json, managedByAdmin);
      const fullyLocked = isMailAccountFullyLocked(lockedFields, managedByAdmin);
      const partiallyPreconfigured = managedByAdmin && !fullyLocked;
      const isComplete = isMailAccountConnectionComplete(acc, pwState.hasPassword);

      const isOwner = acc.owner_id === viewer.id;
      const canEdit = viewerIsAdmin
        ? true
        : isOwner
          ? managedByAdmin
            ? !fullyLocked
            : viewerCanSelfConfig
          : false;
      const canDelete = viewerIsAdmin
        ? true
        : isOwner && !managedByAdmin && viewerCanSelfConfig;

      return {
        id: acc.id,
        owner_id: acc.owner_id,
        owner_username: owner?.username || 'unbekannt',
        owner_name: owner?.display_name || 'Unbekannter Benutzer',
        name: acc.name,
        email_address: acc.email_address,
        imap_host: acc.imap_host,
        imap_port: Number(acc.imap_port),
        imap_security: acc.imap_security,
        imap_username: acc.imap_username,
        folder: serializeImapFolders(acc.folder),
        folders: parseImapFolders(acc.folder),
        only_unread: Boolean(acc.only_unread),
        sender_filter: acc.sender_filter,
        subject_filter: acc.subject_filter,
        attachment_only: true,
        save_matching_email_as_pdf: acc.save_matching_email_as_pdf !== 0,
        email_pdf_senders: acc.email_pdf_senders || '',
        email_pdf_keywords: acc.email_pdf_keywords || '',
        post_action: acc.post_action,
        move_to_folder: acc.move_to_folder,
        imap_tag: acc.imap_tag || '',
        skip_imap_tags: acc.skip_imap_tags || '',
        auto_poll_minutes: Number(acc.auto_poll_minutes),
        run_ai_pipeline: Boolean(acc.run_ai_pipeline),
        default_tag_id: acc.default_tag_id ? Number(acc.default_tag_id) : null,
        default_tag_name: tag?.name || null,
        default_tag_color: tag?.color || null,
        enabled: Boolean(acc.enabled),
        managed_by_admin: managedByAdmin,
        locked_fields: lockedFields,
        is_fully_locked: fullyLocked,
        is_partially_preconfigured: partiallyPreconfigured,
        is_complete: isComplete,
        created_by_admin_name: createdByAdmin?.display_name || null,
        can_edit: canEdit,
        can_delete: canDelete,
        last_polled_at: acc.last_polled_at,
        last_poll_status: acc.last_poll_status,
        last_poll_message: acc.last_poll_message,
        total_imported_docs: Number(acc.total_imported_docs || 0),
        processed_messages_count: processedCountMap.get(acc.id) || 0,
        has_password: pwState.hasPassword,
        password_from_env: pwState.fromEnv,
        password_stored_in_db: pwState.storedInDb,
        password_decryption_unavailable: pwState.decryptionUnavailable,
        created_at: acc.created_at,
      };
    });
  }

  function canAccessMailAccount(user: AuthUser, accountOwnerId: number): boolean {
    return accountOwnerId === user.id || isMailAdmin(user);
  }

  app.get('/api/v1/mail-accounts', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const canSeeAll = isMailAdmin(req.user!);

      const accountRows = canSeeAll
        ? await db.query<EmailAccountRow>('SELECT * FROM email_accounts ORDER BY id DESC')
        : await db.query<EmailAccountRow>(
            'SELECT * FROM email_accounts WHERE owner_id = ? ORDER BY id DESC',
            [req.user!.id]
          );

      const logRows = canSeeAll
        ? await db.query<EmailImportLogRow>(
            'SELECT * FROM email_import_logs ORDER BY id DESC LIMIT 40'
          )
        : await db.query<EmailImportLogRow>(
            'SELECT * FROM email_import_logs WHERE owner_id = ? ORDER BY id DESC LIMIT 40',
            [req.user!.id]
          );

      const accounts = await enrichMailAccounts(accountRows, req.user!);
      const accountNameById = new Map(accountRows.map((a) => [a.id, a.name]));

      const logs = logRows.map((row) => {
        let documentIds: number[] = [];
        try {
          const parsed = JSON.parse(row.document_ids_json || '[]');
          if (Array.isArray(parsed)) {
            documentIds = parsed.map((n) => Number(n)).filter((n) => Number.isInteger(n));
          }
        } catch {
          // ignore malformed json
        }
        return {
          id: row.id,
          account_id: row.account_id,
          account_name: accountNameById.get(row.account_id) || `Postfach #${row.account_id}`,
          owner_id: row.owner_id,
          message_uid: row.message_uid,
          message_subject: row.message_subject,
          message_from: row.message_from,
          message_date: row.message_date,
          attachments_imported: Number(row.attachments_imported || 0),
          document_ids: documentIds,
          status: row.status,
          notes: row.notes,
          created_at: row.created_at,
        };
      });

      res.json({
        accounts,
        logs,
        secretVault: getSecretVaultStatus(),
        canSelfConfigure: canSelfConfigureMail(req.user!),
        isMailAdmin: canSeeAll,
      });
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'E-Mail-Postfächer konnten nicht geladen werden.',
      });
    }
  });

  app.post('/api/v1/mail-accounts/test', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const schema = z.object({
        account_id: z.number().int().positive().optional(),
        imap_host: z.string().trim().min(3).max(253),
        imap_port: z.coerce.number().int().min(1).max(65535).default(993),
        imap_security: z.enum(['tls', 'starttls', 'none']).default('tls'),
        imap_username: z.string().trim().min(1).max(255),
        password: z.string().max(512).optional(),
        folder: z.string().trim().max(2000).optional().default('INBOX'),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Ungültige Verbindungsdaten.' });
        return;
      }

      const admin = isMailAdmin(req.user!);
      let verifiedAccount: EmailAccountRow | undefined;
      let effectiveHost = parsed.data.imap_host;
      let effectivePort = parsed.data.imap_port;
      let effectiveSecurity = parsed.data.imap_security as ImapSecurityMode;
      let effectiveUsername = parsed.data.imap_username;
      let effectivePassword = parsed.data.password;
      let effectiveFolder = parsed.data.folder;

      if (parsed.data.account_id) {
        const existing = await db.get<EmailAccountRow>(
          'SELECT * FROM email_accounts WHERE id = ?',
          [parsed.data.account_id]
        );
        if (!existing || !canAccessMailAccount(req.user!, existing.owner_id)) {
          res.status(404).json({ error: 'E-Mail-Postfach nicht gefunden.' });
          return;
        }
        verifiedAccount = existing;
        if (!admin) {
          const managedByAdmin = Boolean(existing.managed_by_admin);
          const lockedFields = parseLockedMailFields(existing.locked_fields_json, managedByAdmin);
          if (managedByAdmin && isMailAccountFullyLocked(lockedFields, managedByAdmin)) {
            res.status(403).json({
              error: 'Dieses Postfach wird vollständig vom Administrator verwaltet.',
            });
            return;
          }
          if (!managedByAdmin && !canSelfConfigureMail(req.user!)) {
            res.status(403).json({
              error: 'Ihre Benutzergruppe besitzt keine Berechtigung zur E-Mail-Konfiguration.',
            });
            return;
          }
          // Enforce locked connection parameters from DB so stored credentials cannot be redirected
          if (isMailFieldLocked(lockedFields, managedByAdmin, 'imap_host') && existing.imap_host) {
            effectiveHost = existing.imap_host;
          }
          if (isMailFieldLocked(lockedFields, managedByAdmin, 'imap_port')) {
            effectivePort = Number(existing.imap_port);
          }
          if (isMailFieldLocked(lockedFields, managedByAdmin, 'imap_security')) {
            effectiveSecurity = existing.imap_security;
          }
          if (
            isMailFieldLocked(lockedFields, managedByAdmin, 'imap_username') &&
            existing.imap_username
          ) {
            effectiveUsername = existing.imap_username;
          }
          if (isMailFieldLocked(lockedFields, managedByAdmin, 'folder') && existing.folder) {
            effectiveFolder = existing.folder;
          }
          if (isMailFieldLocked(lockedFields, managedByAdmin, 'password')) {
            effectivePassword = undefined;
          }
        }
      } else if (!canSelfConfigureMail(req.user!)) {
        res.status(403).json({
          error:
            'Ihre Benutzergruppe besitzt keine Berechtigung, den E-Mail-Abruf selbst einzurichten.',
        });
        return;
      }

      const result = await testImapConnectionAndListFolders({
        db,
        account: verifiedAccount,
        accountId: verifiedAccount?.id,
        imap_host: effectiveHost,
        imap_port: effectivePort,
        imap_security: effectiveSecurity,
        imap_username: effectiveUsername,
        password: effectivePassword,
        folder: effectiveFolder,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'IMAP-Verbindungstest fehlgeschlagen.',
      });
    }
  });

  app.post('/api/v1/mail-accounts', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const admin = isMailAdmin(req.user!);
      if (!admin && !canSelfConfigureMail(req.user!)) {
        res.status(403).json({
          error:
            'Ihre Benutzergruppe besitzt keine Berechtigung, den E-Mail-Abruf selbst einzurichten.',
        });
        return;
      }

      const parsed = mailAccountSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Ungültige Postfach-Daten.' });
        return;
      }

      const d = parsed.data;

      let targetOwnerId = req.user!.id;
      if (admin && d.owner_id && d.owner_id !== req.user!.id) {
        const targetUser = await db.get<{ id: number }>(
          'SELECT id FROM users WHERE id = ? AND is_active = 1',
          [d.owner_id]
        );
        if (!targetUser) {
          res.status(400).json({ error: 'Der gewählte Zielbenutzer existiert nicht oder ist inaktiv.' });
          return;
        }
        targetOwnerId = targetUser.id;
      } else if (!admin && d.owner_id && d.owner_id !== req.user!.id) {
        res.status(403).json({
          error: 'Nur Administratoren dürfen E-Mail-Postfächer für andere Benutzer einrichten.',
        });
        return;
      }

      const managedByAdmin = admin
        ? Boolean(
            d.managed_by_admin ??
              (targetOwnerId !== req.user!.id || (d.locked_fields && d.locked_fields.length > 0))
          )
        : false;
      const lockedFields = sanitizeLockedFieldsInput(d.locked_fields, managedByAdmin);
      const isPartialPreconfig =
        managedByAdmin && !isMailAccountFullyLocked(lockedFields, managedByAdmin);

      // Require complete connection details unless admin is creating a partial pre-configuration with those fields unlocked
      if (
        (!isPartialPreconfig || isMailFieldLocked(lockedFields, managedByAdmin, 'imap_host')) &&
        d.imap_host.length < 3
      ) {
        res.status(400).json({ error: 'Bitte einen IMAP-Server angeben.' });
        return;
      }
      if (
        (!isPartialPreconfig || isMailFieldLocked(lockedFields, managedByAdmin, 'imap_username')) &&
        d.imap_username.length < 1
      ) {
        res.status(400).json({ error: 'Bitte einen IMAP-Benutzernamen angeben.' });
        return;
      }
      if (
        d.post_action === 'move_folder' &&
        (!isPartialPreconfig || isMailFieldLocked(lockedFields, managedByAdmin, 'move_to_folder')) &&
        !d.move_to_folder.trim()
      ) {
        res.status(400).json({ error: 'Bitte einen Zielordner für die Aktion „Verschieben“ angeben.' });
        return;
      }

      const safeHost = d.imap_host.trim() ? await assertSafeImapHost(d.imap_host) : '';
      const cleanImapTag = sanitizeImapTag(d.imap_tag);
      const cleanSkipImapTags = sanitizeImapSkipTagsList(d.skip_imap_tags);

      if (d.default_tag_id) {
        const visibleTax = await getVisibleTaxonomyIdSets(db, req.user!);
        if (!visibleTax.tagIds.has(d.default_tag_id)) {
          res.status(400).json({ error: 'Das gewählte Standard-Tag ist ungültig oder nicht verfügbar.' });
          return;
        }
      }

      const inserted = await db.run(
        `INSERT INTO email_accounts (
          owner_id, name, email_address, imap_host, imap_port, imap_security,
          imap_username, folder, only_unread, sender_filter, subject_filter,
          attachment_only, save_matching_email_as_pdf, email_pdf_senders, email_pdf_keywords,
          post_action, move_to_folder, imap_tag, skip_imap_tags, auto_poll_minutes,
          run_ai_pipeline, default_tag_id, enabled,
          managed_by_admin, locked_fields_json, created_by_admin_id, last_poll_message
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')`,
        [
          targetOwnerId,
          d.name,
          d.email_address || (isPartialPreconfig ? '' : d.imap_username),
          safeHost,
          d.imap_port,
          d.imap_security,
          d.imap_username,
          serializeImapFolders(d.folder),
          d.only_unread ? 1 : 0,
          d.sender_filter,
          d.subject_filter,
          1,
          d.save_matching_email_as_pdf ? 1 : 0,
          d.email_pdf_senders,
          d.email_pdf_keywords,
          d.post_action as MailPostAction,
          d.move_to_folder,
          cleanImapTag,
          cleanSkipImapTags,
          d.auto_poll_minutes,
          d.run_ai_pipeline ? 1 : 0,
          d.default_tag_id,
          d.enabled ? 1 : 0,
          managedByAdmin ? 1 : 0,
          JSON.stringify(lockedFields),
          managedByAdmin ? req.user!.id : null,
        ]
      );

      const accountId = inserted.lastInsertRowid;
      if (d.password && d.password.length > 0) {
        await saveMailAccountPassword(db, accountId, d.password);
      }

      const createdRow = await db.get<EmailAccountRow>(
        'SELECT * FROM email_accounts WHERE id = ?',
        [accountId]
      );
      const [account] = createdRow ? await enrichMailAccounts([createdRow], req.user!) : [];
      res.status(201).json({ account });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'E-Mail-Postfach konnte nicht gespeichert werden.',
      });
    }
  });

  // Admin-only bulk import of mailboxes (assign to users with full or partial pre-configuration)
  app.post(
    '/api/v1/mail-accounts/import',
    requireAuth,
    requirePermission('settings.manage'),
    async (req: AuthedRequest, res) => {
      try {
        const importItemSchema = z.object({
          owner_id: z.coerce.number().int().positive().optional(),
          owner_username: z.string().trim().max(120).optional(),
          name: z.string().trim().min(1).max(120),
          email_address: z.string().trim().max(255).optional().default(''),
          imap_host: z.string().trim().max(253).optional().default(''),
          imap_port: z.coerce.number().int().min(1).max(65535).optional(),
          imap_security: z.enum(['tls', 'starttls', 'none']).optional(),
          imap_username: z.string().trim().max(255).optional().default(''),
          password: z.string().max(512).optional(),
          folder: z.string().trim().max(2000).optional(),
          only_unread: z.boolean().optional(),
          sender_filter: z.string().trim().max(1000).optional(),
          subject_filter: z.string().trim().max(1000).optional(),
          attachment_only: z.boolean().optional(),
          save_matching_email_as_pdf: z.boolean().optional(),
          email_pdf_senders: z.string().trim().max(2000).optional(),
          email_pdf_keywords: z.string().trim().max(1000).optional(),
          post_action: z.enum(['mark_read', 'none', 'move_folder', 'delete']).optional(),
          move_to_folder: z.string().trim().max(255).optional(),
          imap_tag: z.string().trim().max(64).optional(),
          skip_imap_tags: z.string().trim().max(512).optional(),
          auto_poll_minutes: z.coerce.number().int().min(0).max(10080).optional(),
          run_ai_pipeline: z.boolean().optional(),
          enabled: z.boolean().optional(),
          locked_fields: z.array(z.string().max(64)).max(30).optional(),
        });

        const batchSchema = z.object({
          accounts: z.array(importItemSchema).min(1).max(100),
          defaultOwnerId: z.coerce.number().int().positive().optional(),
          lockMode: z.enum(['full', 'configured', 'custom']).optional().default('full'),
          customLockedFields: z.array(z.string().max(64)).max(30).optional(),
        });

        const parsed = batchSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error: parsed.error.issues[0]?.message || 'Ungültige Import-Daten für E-Mail-Postfächer.',
          });
          return;
        }

        const activeUsers = await db.query<{ id: number; username: string }>(
          'SELECT id, username FROM users WHERE is_active = 1'
        );
        const userById = new Map(activeUsers.map((u) => [u.id, u]));
        const userByName = new Map(activeUsers.map((u) => [u.username.toLowerCase(), u]));

        const createdIds: number[] = [];
        const errors: string[] = [];

        for (let i = 0; i < parsed.data.accounts.length; i += 1) {
          const item = parsed.data.accounts[i];
          const rowLabel = `Eintrag #${i + 1} (${item.name})`;
          try {
            let owner = item.owner_id ? userById.get(item.owner_id) : undefined;
            if (!owner && item.owner_username) {
              owner = userByName.get(item.owner_username.toLowerCase());
            }
            if (!owner && parsed.data.defaultOwnerId) {
              owner = userById.get(parsed.data.defaultOwnerId);
            }
            if (!owner) {
              errors.push(`${rowLabel}: Kein gültiger aktiver Benutzer gefunden.`);
              continue;
            }

            let lockedFields: string[];
            if (item.locked_fields && item.locked_fields.length > 0) {
              lockedFields = sanitizeLockedFieldsInput(item.locked_fields, true);
            } else if (parsed.data.lockMode === 'full') {
              lockedFields = ['*'];
            } else if (parsed.data.lockMode === 'custom') {
              lockedFields = sanitizeLockedFieldsInput(parsed.data.customLockedFields || [], true);
            } else {
              // 'configured': lock only fields explicitly provided in this import row
              const autoLocked: LockableMailField[] = ['name'];
              if (item.email_address) autoLocked.push('email_address');
              if (item.imap_host) autoLocked.push('imap_host');
              if (item.imap_port !== undefined) autoLocked.push('imap_port');
              if (item.imap_security !== undefined) autoLocked.push('imap_security');
              if (item.imap_username) autoLocked.push('imap_username');
              if (item.password) autoLocked.push('password');
              if (item.folder) autoLocked.push('folder');
              if (item.only_unread !== undefined) autoLocked.push('only_unread');
              if (item.sender_filter) autoLocked.push('sender_filter');
              if (item.subject_filter) autoLocked.push('subject_filter');
              if (item.attachment_only !== undefined) autoLocked.push('attachment_only');
              if (item.save_matching_email_as_pdf !== undefined) {
                autoLocked.push('save_matching_email_as_pdf');
              }
              if (item.email_pdf_senders) autoLocked.push('email_pdf_senders');
              if (item.email_pdf_keywords) autoLocked.push('email_pdf_keywords');
              if (item.post_action !== undefined) autoLocked.push('post_action');
              if (item.move_to_folder) autoLocked.push('move_to_folder');
              if (item.imap_tag) autoLocked.push('imap_tag');
              if (item.skip_imap_tags) autoLocked.push('skip_imap_tags');
              if (item.auto_poll_minutes !== undefined) autoLocked.push('auto_poll_minutes');
              if (item.run_ai_pipeline !== undefined) autoLocked.push('run_ai_pipeline');
              if (item.enabled !== undefined) autoLocked.push('enabled');
              lockedFields = autoLocked;
            }

            const fullyLocked = isMailAccountFullyLocked(lockedFields, true);
            const hostRaw = item.imap_host.trim();
            if (fullyLocked && hostRaw.length < 3) {
              errors.push(`${rowLabel}: Vollständig gesperrtes Postfach benötigt einen IMAP-Server.`);
              continue;
            }
            if (fullyLocked && !item.imap_username.trim()) {
              errors.push(`${rowLabel}: Vollständig gesperrtes Postfach benötigt einen IMAP-Benutzernamen.`);
              continue;
            }

            const safeHost = hostRaw ? await assertSafeImapHost(hostRaw) : '';
            const cleanImapTag = sanitizeImapTag(item.imap_tag);
            const cleanSkipImapTags = sanitizeImapSkipTagsList(item.skip_imap_tags);
            const postAction: MailPostAction = item.post_action ?? 'mark_read';
            const moveToFolder = item.move_to_folder ?? '';
            if (postAction === 'move_folder' && fullyLocked && !moveToFolder.trim()) {
              errors.push(`${rowLabel}: Aktion „Verschieben“ benötigt einen Zielordner.`);
              continue;
            }

            const inserted = await db.run(
              `INSERT INTO email_accounts (
                owner_id, name, email_address, imap_host, imap_port, imap_security,
                imap_username, folder, only_unread, sender_filter, subject_filter,
                attachment_only, save_matching_email_as_pdf, email_pdf_senders, email_pdf_keywords,
                post_action, move_to_folder, imap_tag, skip_imap_tags, auto_poll_minutes,
                run_ai_pipeline, default_tag_id, enabled,
                managed_by_admin, locked_fields_json, created_by_admin_id, last_poll_message
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?, '')`,
              [
                owner.id,
                item.name,
                item.email_address || (fullyLocked ? item.imap_username : ''),
                safeHost,
                item.imap_port ?? 993,
                item.imap_security ?? 'tls',
                item.imap_username,
                serializeImapFolders(item.folder?.trim() || 'INBOX'),
                item.only_unread === false ? 0 : 1,
                item.sender_filter ?? '',
                item.subject_filter ?? '',
                1,
                item.save_matching_email_as_pdf === true ? 1 : 0,
                item.email_pdf_senders?.trim() || '',
                item.email_pdf_keywords?.trim() || '',
                postAction,
                moveToFolder,
                cleanImapTag,
                cleanSkipImapTags,
                item.auto_poll_minutes ?? 15,
                item.run_ai_pipeline === false ? 0 : 1,
                item.enabled === false ? 0 : 1,
                JSON.stringify(lockedFields),
                req.user!.id,
              ]
            );

            const accountId = inserted.lastInsertRowid;
            if (item.password && item.password.length > 0) {
              await saveMailAccountPassword(db, accountId, item.password);
            }
            createdIds.push(accountId);
          } catch (rowErr) {
            errors.push(
              `${rowLabel}: ${rowErr instanceof Error ? rowErr.message : 'Import fehlgeschlagen.'}`
            );
          }
        }

        const createdRows: EmailAccountRow[] = [];
        for (const cid of createdIds) {
          const r = await db.get<EmailAccountRow>('SELECT * FROM email_accounts WHERE id = ?', [cid]);
          if (r) createdRows.push(r);
        }
        const accounts = await enrichMailAccounts(createdRows, req.user!);
        res.status(201).json({
          ok: true,
          importedCount: accounts.length,
          errors,
          accounts,
        });
      } catch (err) {
        res.status(500).json({
          error:
            err instanceof Error
              ? err.message
              : 'Import der E-Mail-Postfächer ist fehlgeschlagen.',
        });
      }
    }
  );

  app.put('/api/v1/mail-accounts/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        res.status(400).json({ error: 'Ungültige Postfach-ID.' });
        return;
      }

      const existing = await db.get<EmailAccountRow>('SELECT * FROM email_accounts WHERE id = ?', [
        id,
      ]);
      if (!existing || !canAccessMailAccount(req.user!, existing.owner_id)) {
        res.status(404).json({ error: 'E-Mail-Postfach nicht gefunden.' });
        return;
      }

      const parsed = mailAccountSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Ungültige Postfach-Daten.' });
        return;
      }

      const d = parsed.data;
      const admin = isMailAdmin(req.user!);
      const existingManagedByAdmin = Boolean(existing.managed_by_admin);
      const existingLockedFields = parseLockedMailFields(
        existing.locked_fields_json,
        existingManagedByAdmin
      );
      const existingFullyLocked = isMailAccountFullyLocked(
        existingLockedFields,
        existingManagedByAdmin
      );

      if (!admin) {
        if (existingManagedByAdmin) {
          if (existingFullyLocked) {
            res.status(403).json({
              error:
                'Dieses E-Mail-Postfach wurde vom Administrator eingerichtet und kann vom Benutzer nicht geändert werden.',
            });
            return;
          }
          // Partial pre-configuration: editable independent of mail.configure group permission,
          // ONLY unlocked fields may be modified!
          const modifiedLockedLabel = findModifiedLockedMailField(
            existing,
            d,
            existingLockedFields,
            existingManagedByAdmin
          );
          if (modifiedLockedLabel) {
            res.status(403).json({
              error: `Das Feld „${modifiedLockedLabel}“ wurde vom Administrator vorkonfiguriert und ist gesperrt.`,
            });
            return;
          }
        } else if (!canSelfConfigureMail(req.user!)) {
          res.status(403).json({
            error:
              'Ihre Benutzergruppe besitzt keine Berechtigung, den E-Mail-Abruf selbst zu bearbeiten.',
          });
          return;
        }
      }

      let targetOwnerId = existing.owner_id;
      if (admin && d.owner_id && d.owner_id !== existing.owner_id) {
        const targetUser = await db.get<{ id: number }>(
          'SELECT id FROM users WHERE id = ? AND is_active = 1',
          [d.owner_id]
        );
        if (!targetUser) {
          res.status(400).json({ error: 'Der gewählte Zielbenutzer existiert nicht oder ist inaktiv.' });
          return;
        }
        targetOwnerId = targetUser.id;
      }

      const nextManagedByAdmin = admin
        ? d.managed_by_admin !== undefined
          ? d.managed_by_admin
          : existingManagedByAdmin || targetOwnerId !== req.user!.id
        : existingManagedByAdmin;
      const nextLockedFields = admin
        ? d.locked_fields !== undefined
          ? sanitizeLockedFieldsInput(d.locked_fields, nextManagedByAdmin)
          : nextManagedByAdmin
            ? existingLockedFields.length > 0
              ? existingLockedFields
              : ['*']
            : []
        : existingLockedFields;
      const nextCreatedByAdminId = admin
        ? nextManagedByAdmin
          ? existing.created_by_admin_id ?? req.user!.id
          : null
        : existing.created_by_admin_id ?? null;

      const isPartialPreconfig =
        nextManagedByAdmin && !isMailAccountFullyLocked(nextLockedFields, nextManagedByAdmin);

      // Non-admins finishing a partial pre-config (or editing self-config) should provide valid host/user once unlocked
      if (
        (!admin || !isPartialPreconfig || isMailFieldLocked(nextLockedFields, nextManagedByAdmin, 'imap_host')) &&
        d.imap_host.length < 3
      ) {
        res.status(400).json({ error: 'Bitte einen IMAP-Server angeben.' });
        return;
      }
      if (
        (!admin || !isPartialPreconfig || isMailFieldLocked(nextLockedFields, nextManagedByAdmin, 'imap_username')) &&
        d.imap_username.length < 1
      ) {
        res.status(400).json({ error: 'Bitte einen IMAP-Benutzernamen angeben.' });
        return;
      }
      if (
        d.post_action === 'move_folder' &&
        (!admin || !isPartialPreconfig || isMailFieldLocked(nextLockedFields, nextManagedByAdmin, 'move_to_folder')) &&
        !d.move_to_folder.trim()
      ) {
        res.status(400).json({ error: 'Bitte einen Zielordner für die Aktion „Verschieben“ angeben.' });
        return;
      }

      const safeHost = d.imap_host.trim() ? await assertSafeImapHost(d.imap_host) : '';
      const cleanImapTag = sanitizeImapTag(d.imap_tag);
      const cleanSkipImapTags = sanitizeImapSkipTagsList(d.skip_imap_tags);

      if (d.default_tag_id && d.default_tag_id !== existing.default_tag_id) {
        const visibleTax = await getVisibleTaxonomyIdSets(db, req.user!);
        if (!visibleTax.tagIds.has(d.default_tag_id)) {
          res.status(400).json({ error: 'Das gewählte Standard-Tag ist ungültig oder nicht verfügbar.' });
          return;
        }
      }

      await db.run(
        `UPDATE email_accounts
         SET owner_id = ?, name = ?, email_address = ?, imap_host = ?, imap_port = ?,
             imap_security = ?, imap_username = ?, folder = ?, only_unread = ?,
             sender_filter = ?, subject_filter = ?, attachment_only = ?,
             save_matching_email_as_pdf = ?, email_pdf_senders = ?, email_pdf_keywords = ?,
             post_action = ?, move_to_folder = ?, imap_tag = ?, skip_imap_tags = ?,
             auto_poll_minutes = ?, run_ai_pipeline = ?, default_tag_id = ?, enabled = ?,
             managed_by_admin = ?, locked_fields_json = ?, created_by_admin_id = ?
         WHERE id = ?`,
        [
          targetOwnerId,
          d.name,
          isMailFieldLocked(nextLockedFields, nextManagedByAdmin, 'email_address')
            ? d.email_address
            : d.email_address || (admin && isPartialPreconfig ? '' : d.imap_username),
          safeHost,
          d.imap_port,
          d.imap_security,
          d.imap_username,
          serializeImapFolders(d.folder),
          d.only_unread ? 1 : 0,
          d.sender_filter,
          d.subject_filter,
          1,
          d.save_matching_email_as_pdf ? 1 : 0,
          d.email_pdf_senders,
          d.email_pdf_keywords,
          d.post_action as MailPostAction,
          d.move_to_folder,
          cleanImapTag,
          cleanSkipImapTags,
          d.auto_poll_minutes,
          d.run_ai_pipeline ? 1 : 0,
          d.default_tag_id,
          d.enabled ? 1 : 0,
          nextManagedByAdmin ? 1 : 0,
          JSON.stringify(nextLockedFields),
          nextCreatedByAdminId,
          id,
        ]
      );

      if (d.password && d.password.length > 0) {
        await saveMailAccountPassword(db, id, d.password);
      }

      const updatedRow = await db.get<EmailAccountRow>(
        'SELECT * FROM email_accounts WHERE id = ?',
        [id]
      );
      const [account] = updatedRow ? await enrichMailAccounts([updatedRow], req.user!) : [];
      res.json({ account });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'E-Mail-Postfach konnte nicht aktualisiert werden.',
      });
    }
  });

  app.delete('/api/v1/mail-accounts/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        res.status(400).json({ error: 'Ungültige Postfach-ID.' });
        return;
      }

      const existing = await db.get<EmailAccountRow>('SELECT * FROM email_accounts WHERE id = ?', [
        id,
      ]);
      if (!existing || !canAccessMailAccount(req.user!, existing.owner_id)) {
        res.status(404).json({ error: 'E-Mail-Postfach nicht gefunden.' });
        return;
      }

      const admin = isMailAdmin(req.user!);
      if (!admin) {
        if (existing.managed_by_admin) {
          res.status(403).json({
            error:
              'Vom Administrator eingerichtete oder vorkonfigurierte Postfächer können nicht gelöscht werden.',
          });
          return;
        }
        if (!canSelfConfigureMail(req.user!)) {
          res.status(403).json({
            error:
              'Ihre Benutzergruppe besitzt keine Berechtigung, E-Mail-Postfächer zu löschen.',
          });
          return;
        }
      }

      clearRuntimeMailPassword(id);
      await db.run('DELETE FROM email_accounts WHERE id = ?', [id]);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'E-Mail-Postfach konnte nicht gelöscht werden.',
      });
    }
  });

  app.post('/api/v1/mail-accounts/:id/poll', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) {
        res.status(400).json({ error: 'Ungültige Postfach-ID.' });
        return;
      }

      const existing = await db.get<EmailAccountRow>('SELECT * FROM email_accounts WHERE id = ?', [
        id,
      ]);
      if (!existing || !canAccessMailAccount(req.user!, existing.owner_id)) {
        res.status(404).json({ error: 'E-Mail-Postfach nicht gefunden.' });
        return;
      }

      const overridePassword =
        typeof req.body?.password === 'string' && req.body.password.length > 0
          ? req.body.password
          : undefined;
      if (overridePassword && !isMailAdmin(req.user!)) {
        const managedByAdmin = Boolean(existing.managed_by_admin);
        const lockedFields = parseLockedMailFields(existing.locked_fields_json, managedByAdmin);
        if (isMailFieldLocked(lockedFields, managedByAdmin, 'password')) {
          res.status(403).json({
            error:
              'Das Passwort dieses Postfachs wird vom Administrator verwaltet und kann nicht geändert werden.',
          });
          return;
        }
      }

      let pollAccountRow = existing;
      if (overridePassword) {
        await saveMailAccountPassword(db, id, overridePassword);
        pollAccountRow =
          (await db.get<EmailAccountRow>('SELECT * FROM email_accounts WHERE id = ?', [id])) ||
          existing;
      }

      const result = await pollEmailAccount(db, pollAccountRow, { overridePassword });
      const refreshed = await db.get<EmailAccountRow>(
        'SELECT * FROM email_accounts WHERE id = ?',
        [id]
      );
      const [account] = refreshed ? await enrichMailAccounts([refreshed], req.user!) : [];
      res.json({ result, account });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'E-Mail-Abruf fehlgeschlagen.',
      });
    }
  });

  app.post('/api/v1/mail-accounts/poll-all', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const accounts = await db.query<EmailAccountRow>(
        'SELECT * FROM email_accounts WHERE owner_id = ? AND enabled = 1 ORDER BY id ASC',
        [req.user!.id]
      );
      const results: Array<{
        accountId: number;
        accountName: string;
        ok: boolean;
        importedDocuments: number;
        message: string;
      }> = [];

      for (const acc of accounts) {
        if (!acc.imap_host?.trim() || !acc.imap_username?.trim()) {
          continue;
        }
        try {
          const r = await pollEmailAccount(db, acc);
          results.push({
            accountId: acc.id,
            accountName: acc.name,
            ok: true,
            importedDocuments: r.importedDocuments,
            message: r.message,
          });
        } catch (err) {
          results.push({
            accountId: acc.id,
            accountName: acc.name,
            ok: false,
            importedDocuments: 0,
            message: err instanceof Error ? err.message : 'Abruf fehlgeschlagen',
          });
        }
      }

      res.json({ results });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Gesamtabruf fehlgeschlagen.',
      });
    }
  });

  // =========================================================================
  // Frontend Serving (Vite Dev Middleware or Static Production Build)
  // =========================================================================

  // Serve PDF.js static runtime assets (CMaps, Standard Fonts, WASM decoders, CMYK ICC profiles)
  // in both dev and production so complex corporate PDFs render completely without any CDN.
  const pdfjsSubdirs = ['cmaps', 'standard_fonts', 'wasm', 'iccs'] as const;
  for (const subDir of pdfjsSubdirs) {
    const distSubDir = path.resolve(process.cwd(), 'dist', 'pdfjs', subDir);
    const nodeModulesSubDir = path.resolve(process.cwd(), 'node_modules', 'pdfjs-dist', subDir);
    const resolvedDir = fs.existsSync(distSubDir) ? distSubDir : nodeModulesSubDir;
    if (fs.existsSync(resolvedDir)) {
      app.use(
        `/pdfjs/${subDir}`,
        express.static(resolvedDir, {
          maxAge: '7d',
          setHeaders(res, filePath) {
            if (filePath.endsWith('.wasm')) {
              res.setHeader('Content-Type', 'application/wasm');
            } else if (filePath.endsWith('.js') || filePath.endsWith('.mjs')) {
              res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
            } else if (filePath.endsWith('.ttf')) {
              res.setHeader('Content-Type', 'font/ttf');
            } else if (
              filePath.endsWith('.bcmap') ||
              filePath.endsWith('.icc') ||
              filePath.endsWith('.pfb')
            ) {
              res.setHeader('Content-Type', 'application/octet-stream');
            }
          },
        })
      );
    }
  }

  const httpServer = http.createServer(app);

  let viteServer: { close: () => Promise<void> } | null = null;

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: { server: httpServer },
        allowedHosts: true,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    viteServer = vite;
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      express.static(distDir, {
        setHeaders(res, filePath) {
          if (filePath.endsWith('sw.js') || filePath.endsWith('registerSW.js')) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          } else if (filePath.endsWith('.webmanifest')) {
            res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache');
          } else if (filePath.endsWith('.mjs')) {
            res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
          }
        },
      })
    );
    app.get('*', (req, res) => {
      if (req.path.startsWith('/assets/') || req.path.startsWith('/pdfjs/')) {
        res.status(404).end();
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Periodic auto-sync for enabled external calendars, IMAP email accounts, email ledger & trash retention purge
  const backgroundSyncTimer = setInterval(() => {
    if (shuttingDown) return;
    void runDueCalendarSyncs(db).catch((err) => {
      console.warn('Scheduled calendar sync tick error:', err);
    });
    void runDueEmailPolls(db).catch((err) => {
      console.warn('Scheduled email poll tick error:', err);
    });
    void runPeriodicEmailLedgerPurge(db).catch((err) => {
      console.warn('Scheduled email ledger retention purge error:', err);
    });
    void runPeriodicTrashPurge(db).catch((err) => {
      console.warn('Scheduled trash retention purge error:', err);
    });
  }, 60 * 1000);
  backgroundSyncTimer.unref();

  const port = Number(process.env.PORT || 3000);
  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`Archivium server listening on http://0.0.0.0:${port} (DB: ${db.driver})`);
  });

  const gracefulShutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(
      `Received ${signal}, shutting down Archivium gracefully (active worker job: ${isWorkerBusy() ? 'yes' : 'no'})...`
    );
    clearInterval(backgroundSyncTimer);

    const HARD_EXIT_MS = 55_000;
    const DRAIN_TIMEOUT_MS = 45_000;

    const forceTimer = setTimeout(() => {
      console.error('Graceful shutdown timed out — forcing exit.');
      process.exit(1);
    }, HARD_EXIT_MS);
    forceTimer.unref();

    const closeHttpPromise = new Promise<void>((resolve) => {
      let resolved = false;
      const done = () => {
        if (resolved) return;
        resolved = true;
        resolve();
      };
      httpServer.close(() => done());
      // Drop idle keep-alive sockets immediately while allowing active uploads/requests to finish
      httpServer.closeIdleConnections?.();
      const httpTimeout = setTimeout(() => {
        httpServer.closeAllConnections?.();
        done();
      }, DRAIN_TIMEOUT_MS);
      httpTimeout.unref();
    });

    const drainWorkerPromise = stopWorkerAndDrain(DRAIN_TIMEOUT_MS).then(({ drained }) => {
      if (!drained) {
        console.warn(
          '[worker] Laufender Job konnte im Shutdown-Zeitfenster nicht beendet werden — wird nach Neustart automatisch neu eingereiht.'
        );
      }
    });

    void Promise.allSettled([closeHttpPromise, drainWorkerPromise])
      .then(async () => {
        if (viteServer) {
          await viteServer.close().catch(() => {});
        }
        await db.close().catch((err) => {
          console.warn('Database close warning during shutdown:', err);
        });
        clearTimeout(forceTimer);
        console.log('Archivium shutdown complete.');
        process.exit(0);
      })
      .catch((err) => {
        console.error('Error during graceful shutdown:', err);
        clearTimeout(forceTimer);
        process.exit(1);
      });
  };

  process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.once('SIGINT', () => gracefulShutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
