import crypto from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';
import { PDFDocument } from 'pdf-lib';
import type { DbAdapter } from '../db/adapter.ts';

export const MAX_USER_PDF_PASSWORDS = 10;
const ENVELOPE_PREFIX = 'ARCP1$';
const HKDF_INFO_ENC = 'archivium-pdf-passwords-enc-v1';
const HKDF_INFO_MAC = 'archivium-pdf-passwords-fp-v1';

export type PdfPasswordKeySource = 'pdf_env' | 'storage_env' | 'ephemeral';

export interface PdfPasswordEncryptionStatus {
  keyPersistent: boolean;
  keySource: PdfPasswordKeySource;
}

export interface UserPdfPasswordPublicItem {
  id: number;
  label: string;
  created_at: string;
  last_used_at: string | null;
  use_count: number;
  decryption_unavailable: boolean;
}

export interface UserPdfPasswordListResponse {
  passwords: UserPdfPasswordPublicItem[];
  maxCount: number;
  keyPersistent: boolean;
  keySource: PdfPasswordKeySource;
}

export type PdfProtectionInspection =
  | 'plain'
  | 'owner_restricted'
  | 'password_required'
  | 'invalid';

export type IncomingPdfResult =
  | { status: 'unchanged'; buffer: Buffer }
  | {
      status: 'unlocked';
      buffer: Buffer;
      method: 'owner_stripped' | 'one_time' | 'password_list';
      matchedPasswordId?: number;
      matchedLabel?: string;
    }
  | { status: 'invalid_password' }
  | { status: 'password_required' };

interface QpdfRuntimeFS {
  writeFile(path: string, data: Uint8Array): void;
  readFile(path: string): Uint8Array;
  unlink(path: string): void;
  analyzePath?: (path: string) => { exists: boolean };
}

interface QpdfRuntimeInstance {
  callMain(args: string[]): number;
  FS: QpdfRuntimeFS;
}

type QpdfFactory = (opts?: {
  locateFile?: (filename: string) => string;
  noInitialRun?: boolean;
  print?: (text: string) => void;
  printErr?: (text: string) => void;
}) => Promise<QpdfRuntimeInstance>;

const require = createRequire(import.meta.url);
let cachedQpdfFactory: QpdfFactory | null = null;
let cachedQpdfWasmPath: string | null = null;

function loadQpdfFactory(): { factory: QpdfFactory; wasmPath: string } {
  if (!cachedQpdfFactory || !cachedQpdfWasmPath) {
    const mod = require('@neslinesli93/qpdf-wasm');
    const pkgDir = path.dirname(require.resolve('@neslinesli93/qpdf-wasm/package.json'));
    cachedQpdfWasmPath = path.join(pkgDir, 'dist', 'qpdf.wasm');
    cachedQpdfFactory = (typeof mod === 'function' ? mod : mod.default) as QpdfFactory;
  }
  return { factory: cachedQpdfFactory, wasmPath: cachedQpdfWasmPath };
}

async function createIsolatedQpdfInstance(): Promise<QpdfRuntimeInstance> {
  const { factory, wasmPath } = loadQpdfFactory();
  return await factory({
    locateFile: () => wasmPath,
    noInitialRun: true,
    print: () => {},
    printErr: () => {},
  });
}

function invokeQpdfMainSafe(qpdf: QpdfRuntimeInstance, args: string[]): number {
  const prevExitCode = process.exitCode;
  try {
    return qpdf.callMain(args);
  } catch (err: unknown) {
    if (err && typeof err === 'object' && 'status' in err && typeof (err as { status?: unknown }).status === 'number') {
      return (err as { status: number }).status;
    }
    return 2;
  } finally {
    // Emscripten mutates process.exitCode on non-zero return codes; always restore it.
    process.exitCode = prevExitCode;
  }
}

// Ephemeral fallback key when neither PDF_PASSWORD_ENCRYPTION_KEY nor STORAGE_ENCRYPTION_KEY is set
let ephemeralMasterKey: Buffer | null = null;

function normalizeKeyMaterial(raw: string): Buffer {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  return crypto.createHash('sha256').update(trimmed, 'utf8').digest();
}

function resolveMasterKey(): { key: Buffer; source: PdfPasswordKeySource; persistent: boolean } {
  const pdfEnv = (process.env.PDF_PASSWORD_ENCRYPTION_KEY || '').trim();
  if (pdfEnv.length > 0) {
    return { key: normalizeKeyMaterial(pdfEnv), source: 'pdf_env', persistent: true };
  }
  const storageEnv = (process.env.STORAGE_ENCRYPTION_KEY || '').trim();
  if (storageEnv.length > 0) {
    return { key: normalizeKeyMaterial(storageEnv), source: 'storage_env', persistent: true };
  }
  if (!ephemeralMasterKey) {
    ephemeralMasterKey = crypto.randomBytes(32);
  }
  return { key: ephemeralMasterKey, source: 'ephemeral', persistent: false };
}

export function getPdfPasswordEncryptionStatus(): PdfPasswordEncryptionStatus {
  const resolved = resolveMasterKey();
  return {
    keyPersistent: resolved.persistent,
    keySource: resolved.source,
  };
}

function deriveUserKey(masterKey: Buffer, userId: number, salt: Buffer, purpose: string): Buffer {
  const info = Buffer.from(`${purpose}:user:${userId}`, 'utf8');
  return Buffer.from(crypto.hkdfSync('sha256', masterKey, salt, info, 32));
}

export function encryptUserPdfPassword(userId: number, plainPassword: string): string {
  const { key: masterKey } = resolveMasterKey();
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const subKey = deriveUserKey(masterKey, userId, salt, HKDF_INFO_ENC);

  const cipher = crypto.createCipheriv('aes-256-gcm', subKey, iv);
  cipher.setAAD(Buffer.from(`archivium-pdf-pwd:${userId}`, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plainPassword, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const payload = Buffer.concat([salt, iv, authTag, ciphertext]).toString('base64url');
  return `${ENVELOPE_PREFIX}${payload}`;
}

export function decryptUserPdfPassword(userId: number, encoded: string): string | null {
  if (!encoded || !encoded.startsWith(ENVELOPE_PREFIX)) {
    return null;
  }
  try {
    const raw = Buffer.from(encoded.slice(ENVELOPE_PREFIX.length), 'base64url');
    if (raw.length < 16 + 12 + 16 + 1) return null;

    const salt = raw.subarray(0, 16);
    const iv = raw.subarray(16, 28);
    const authTag = raw.subarray(28, 44);
    const ciphertext = raw.subarray(44);

    const { key: masterKey } = resolveMasterKey();
    const subKey = deriveUserKey(masterKey, userId, salt, HKDF_INFO_ENC);

    const decipher = crypto.createDecipheriv('aes-256-gcm', subKey, iv);
    decipher.setAAD(Buffer.from(`archivium-pdf-pwd:${userId}`, 'utf8'));
    decipher.setAuthTag(authTag);

    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    return plain;
  } catch {
    return null;
  }
}

export function computePdfPasswordFingerprint(userId: number, plainPassword: string): string {
  const { key: masterKey } = resolveMasterKey();
  const macKey = deriveUserKey(masterKey, userId, Buffer.alloc(16, 0), HKDF_INFO_MAC);
  return crypto.createHmac('sha256', macKey).update(plainPassword, 'utf8').digest('hex');
}

export function isPdfBuffer(buffer: Buffer, mimeType?: string | null, filename?: string | null): boolean {
  const mime = (mimeType || '').toLowerCase().trim();
  const name = (filename || '').toLowerCase().trim();
  if (mime === 'application/pdf' || name.endsWith('.pdf')) {
    return true;
  }
  if (buffer.length >= 5) {
    const head = buffer.subarray(0, Math.min(buffer.length, 1024)).toString('latin1');
    return head.includes('%PDF-');
  }
  return false;
}

function bufferLooksEncryptedPdf(buffer: Buffer): boolean {
  if (buffer.length < 16) return false;
  // Standard PDF trailer/dictionary markers for encryption
  const tailSlice = buffer.subarray(Math.max(0, buffer.length - 65536)).toString('latin1');
  if (tailSlice.includes('/Encrypt')) return true;
  const headSlice = buffer.subarray(0, Math.min(buffer.length, 65536)).toString('latin1');
  return headSlice.includes('/Encrypt');
}

/**
 * Inspects whether a PDF buffer is plain, has owner-only restrictions (empty user password),
 * requires a user password, or is invalid/corrupted.
 */
export async function inspectPdfProtection(pdfBuffer: Buffer): Promise<PdfProtectionInspection> {
  if (!pdfBuffer || pdfBuffer.length < 8) return 'invalid';

  try {
    const checkQpdf = await createIsolatedQpdfInstance();
    checkQpdf.FS.writeFile('/in.pdf', new Uint8Array(pdfBuffer));

    const encRc = invokeQpdfMainSafe(checkQpdf, ['--is-encrypted', '/in.pdf']);
    const qpdfConfirmedEncrypted = encRc === 0 || encRc === 3;
    if (!qpdfConfirmedEncrypted && encRc === 2) {
      // QPDF exit code 2 for --is-encrypted means NOT encrypted (or not a valid PDF)
      const head = pdfBuffer.subarray(0, Math.min(pdfBuffer.length, 1024)).toString('latin1');
      if (head.includes('%PDF-') && !bufferLooksEncryptedPdf(pdfBuffer)) {
        return 'plain';
      }
    }

    // Try decrypting with empty password on a fresh QPDF instance (handles owner-only restrictions cleanly)
    const emptyQpdf = await createIsolatedQpdfInstance();
    emptyQpdf.FS.writeFile('/in.pdf', new Uint8Array(pdfBuffer));
    const emptyRc = invokeQpdfMainSafe(emptyQpdf, ['--password=', '--decrypt', '/in.pdf', '/out.pdf']);
    if (emptyRc === 0 || emptyRc === 3) {
      return qpdfConfirmedEncrypted ? 'owner_restricted' : 'plain';
    }

    // If QPDF confirmed encryption OR empty-password decryption failed on a PDF containing
    // an /Encrypt dictionary (e.g., linearized AES-256 / RC4-128 PDFs where qpdf --is-encrypted
    // exits with code 2 "invalid password"), require a user password directly.
    // Do NOT let pdf-lib override this back to 'plain' (pdf-lib misses encryption on linearized PDFs).
    if (qpdfConfirmedEncrypted || bufferLooksEncryptedPdf(pdfBuffer)) {
      return 'password_required';
    }

    // Confirm with pdf-lib whether encryption is the actual reason (vs. corrupt file)
    try {
      await PDFDocument.load(pdfBuffer, { ignoreEncryption: false });
      return 'plain';
    } catch (pdfLibErr: unknown) {
      const msg = pdfLibErr instanceof Error ? pdfLibErr.message : String(pdfLibErr);
      if (/encrypted|password/i.test(msg) || bufferLooksEncryptedPdf(pdfBuffer)) {
        return 'password_required';
      }
      return 'invalid';
    }
  } catch {
    try {
      await PDFDocument.load(pdfBuffer, { ignoreEncryption: false });
      return 'plain';
    } catch (pdfLibErr: unknown) {
      const msg = pdfLibErr instanceof Error ? pdfLibErr.message : String(pdfLibErr);
      if (/encrypted|password/i.test(msg) || bufferLooksEncryptedPdf(pdfBuffer)) {
        return 'password_required';
      }
      return 'invalid';
    }
  }
}

async function runSingleQpdfDecryptAttempt(
  pdfBuffer: Buffer,
  passwordArgs: string[]
): Promise<Buffer | null> {
  const qpdf = await createIsolatedQpdfInstance();
  qpdf.FS.writeFile('/in.pdf', new Uint8Array(pdfBuffer));

  const rc = invokeQpdfMainSafe(qpdf, [...passwordArgs, '--decrypt', '/in.pdf', '/out.pdf']);
  // QPDF returns 0 on success, 3 on success with minor warnings
  if (rc !== 0 && rc !== 3) {
    return null;
  }

  const outBytes = qpdf.FS.readFile('/out.pdf');
  if (!outBytes || outBytes.byteLength < 16) {
    return null;
  }
  // Always copy out of WASM memory into an independent Node Buffer
  const decryptedBuffer = Buffer.from(outBytes);

  // Double-check that encryption was genuinely removed
  const verifyQpdf = await createIsolatedQpdfInstance();
  verifyQpdf.FS.writeFile('/verify.pdf', new Uint8Array(decryptedBuffer));
  const stillEncRc = invokeQpdfMainSafe(verifyQpdf, ['--is-encrypted', '/verify.pdf']);
  if (stillEncRc === 0 || stillEncRc === 3) {
    return null;
  }

  return decryptedBuffer;
}

/**
 * Attempts to decrypt a password-protected PDF buffer using the given password and
 * returns a clean, permanently unencrypted PDF buffer.
 */
export async function decryptPdfBufferWithPassword(
  pdfBuffer: Buffer,
  password: string
): Promise<{ ok: true; decryptedBuffer: Buffer } | { ok: false }> {
  try {
    const primary = await runSingleQpdfDecryptAttempt(pdfBuffer, [`--password=${password}`]);
    if (primary) {
      return { ok: true, decryptedBuffer: primary };
    }

    // Legacy R=2/3/4 PDFs (RC4 / AES-128) often encode non-ASCII passwords (e.g. German umlauts)
    // in ISO-8859-1 / Latin-1 instead of UTF-8. Retry using raw Latin-1 hex bytes.
    if (/[^\x00-\x7f]/.test(password)) {
      const latin1Hex = Buffer.from(password, 'latin1').toString('hex');
      const latin1Attempt = await runSingleQpdfDecryptAttempt(pdfBuffer, [
        '--password-mode=hex-bytes',
        `--password=${latin1Hex}`,
      ]);
      if (latin1Attempt) {
        return { ok: true, decryptedBuffer: latin1Attempt };
      }
    }

    return { ok: false };
  } catch {
    return { ok: false };
  }
}

export async function listUserPdfPasswords(
  db: DbAdapter,
  userId: number
): Promise<UserPdfPasswordListResponse> {
  const rows = await db.query<{
    id: number;
    label: string;
    password_enc: string;
    created_at: string;
    last_used_at: string | null;
    use_count: number;
  }>(
    `SELECT id, label, password_enc, created_at, last_used_at, use_count
     FROM user_pdf_passwords
     WHERE user_id = ?
     ORDER BY created_at DESC, id DESC`,
    [userId]
  );

  const encStatus = getPdfPasswordEncryptionStatus();
  const passwords: UserPdfPasswordPublicItem[] = rows.map((row) => ({
    id: Number(row.id),
    label: String(row.label || ''),
    created_at: String(row.created_at),
    last_used_at: row.last_used_at ? String(row.last_used_at) : null,
    use_count: Number(row.use_count || 0),
    decryption_unavailable: decryptUserPdfPassword(userId, String(row.password_enc)) === null,
  }));

  return {
    passwords,
    maxCount: MAX_USER_PDF_PASSWORDS,
    keyPersistent: encStatus.keyPersistent,
    keySource: encStatus.keySource,
  };
}

export async function addUserPdfPassword(
  db: DbAdapter,
  userId: number,
  input: { label?: string; password: string }
): Promise<UserPdfPasswordPublicItem> {
  const password = input.password;
  if (!password || password.length === 0) {
    throw new Error('Bitte ein PDF-Passwort angeben.');
  }
  if (password.length > 256) {
    throw new Error('Das PDF-Passwort darf maximal 256 Zeichen lang sein.');
  }
  const label = (input.label || '').trim().slice(0, 80);

  const countRow = await db.get<{ c: number }>(
    'SELECT COUNT(*) AS c FROM user_pdf_passwords WHERE user_id = ?',
    [userId]
  );
  if (Number(countRow?.c || 0) >= MAX_USER_PDF_PASSWORDS) {
    throw new Error(
      `Maximal ${MAX_USER_PDF_PASSWORDS} gespeicherte PDF-Passwörter pro Benutzer erlaubt. Bitte zuerst einen Eintrag entfernen.`
    );
  }

  const fingerprint = computePdfPasswordFingerprint(userId, password);
  const duplicate = await db.get<{ id: number }>(
    'SELECT id FROM user_pdf_passwords WHERE user_id = ? AND password_fingerprint = ?',
    [userId, fingerprint]
  );
  if (duplicate) {
    throw new Error('Dieses PDF-Passwort ist bereits in Ihrer Passwortliste hinterlegt.');
  }

  const encrypted = encryptUserPdfPassword(userId, password);
  const inserted = await db.run(
    `INSERT INTO user_pdf_passwords (user_id, label, password_enc, password_fingerprint)
     VALUES (?, ?, ?, ?)`,
    [userId, label, encrypted, fingerprint]
  );

  const row = await db.get<{
    id: number;
    label: string;
    created_at: string;
    last_used_at: string | null;
    use_count: number;
  }>(
    `SELECT id, label, created_at, last_used_at, use_count
     FROM user_pdf_passwords
     WHERE id = ? AND user_id = ?`,
    [inserted.lastInsertRowid, userId]
  );

  return {
    id: Number(row?.id ?? inserted.lastInsertRowid),
    label: String(row?.label ?? label),
    created_at: String(row?.created_at ?? new Date().toISOString()),
    last_used_at: row?.last_used_at ? String(row.last_used_at) : null,
    use_count: Number(row?.use_count ?? 0),
    decryption_unavailable: false,
  };
}

export async function deleteUserPdfPassword(
  db: DbAdapter,
  userId: number,
  passwordId: number
): Promise<boolean> {
  const result = await db.run(
    'DELETE FROM user_pdf_passwords WHERE id = ? AND user_id = ?',
    [passwordId, userId]
  );
  return result.changes > 0;
}

export async function tryDecryptPdfWithUserPasswordList(
  db: DbAdapter,
  userId: number,
  pdfBuffer: Buffer
): Promise<
  | { ok: true; decryptedBuffer: Buffer; matchedPasswordId: number; matchedLabel: string }
  | { ok: false; triedCount: number }
> {
  const rows = await db.query<{
    id: number;
    label: string;
    password_enc: string;
  }>(
    `SELECT id, label, password_enc
     FROM user_pdf_passwords
     WHERE user_id = ?
     ORDER BY use_count DESC, id DESC
     LIMIT ${MAX_USER_PDF_PASSWORDS}`,
    [userId]
  );

  let triedCount = 0;
  for (const row of rows) {
    const plain = decryptUserPdfPassword(userId, String(row.password_enc));
    if (!plain) continue;
    triedCount += 1;

    const attempt = await decryptPdfBufferWithPassword(pdfBuffer, plain);
    if (attempt.ok) {
      const nowIso = new Date().toISOString().slice(0, 19).replace('T', ' ');
      await db.run(
        `UPDATE user_pdf_passwords
         SET use_count = use_count + 1, last_used_at = ?
         WHERE id = ? AND user_id = ?`,
        [nowIso, Number(row.id), userId]
      );
      return {
        ok: true,
        decryptedBuffer: attempt.decryptedBuffer,
        matchedPasswordId: Number(row.id),
        matchedLabel: String(row.label || ''),
      };
    }
  }

  return { ok: false, triedCount };
}

/**
 * Processes an incoming PDF buffer on upload or email import:
 * - Plain PDFs pass through unchanged.
 * - Owner-restricted PDFs (empty user password) have restrictions cleanly stripped.
 * - If a one-time password was explicitly provided, it is tried first (failing with 'invalid_password' if wrong).
 * - Otherwise, if autoTryUserId is supplied, the owner's personal PDF password list (max 10) is tried.
 * - If still locked, returns 'password_required' so the document can be stored and unlocked later.
 */
export async function processIncomingPdfBuffer(
  db: DbAdapter,
  pdfBuffer: Buffer,
  options: {
    oneTimePassword?: string | null;
    autoTryUserId?: number | null;
  } = {}
): Promise<IncomingPdfResult> {
  const inspection = await inspectPdfProtection(pdfBuffer);

  if (inspection === 'plain' || inspection === 'invalid') {
    return { status: 'unchanged', buffer: pdfBuffer };
  }

  if (inspection === 'owner_restricted') {
    const stripped = await decryptPdfBufferWithPassword(pdfBuffer, '');
    if (stripped.ok) {
      return { status: 'unlocked', buffer: stripped.decryptedBuffer, method: 'owner_stripped' };
    }
    return { status: 'unchanged', buffer: pdfBuffer };
  }

  // PDF requires a user password
  const oneTime = typeof options.oneTimePassword === 'string' ? options.oneTimePassword : '';
  if (oneTime.length > 0) {
    const unlocked = await decryptPdfBufferWithPassword(pdfBuffer, oneTime);
    if (unlocked.ok) {
      return { status: 'unlocked', buffer: unlocked.decryptedBuffer, method: 'one_time' };
    }
    return { status: 'invalid_password' };
  }

  if (options.autoTryUserId && Number.isInteger(options.autoTryUserId) && options.autoTryUserId > 0) {
    const listAttempt = await tryDecryptPdfWithUserPasswordList(db, options.autoTryUserId, pdfBuffer);
    if (listAttempt.ok) {
      return {
        status: 'unlocked',
        buffer: listAttempt.decryptedBuffer,
        method: 'password_list',
        matchedPasswordId: listAttempt.matchedPasswordId,
        matchedLabel: listAttempt.matchedLabel,
      };
    }
  }

  return { status: 'password_required' };
}
