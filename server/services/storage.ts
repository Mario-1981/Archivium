import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { DbAdapter } from '../db/adapter.ts';
import {
  getDbEncryptedAppSecret,
  getSecretVaultStatus,
  setDbEncryptedAppSecret,
  type SecretVaultStatus,
} from './secretVault.ts';

export type StorageDriver = 'local' | 's3' | 'webdav';
export type StorageCategory = 'uploads' | 'archives';

export interface S3StorageConfig {
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  accessKeyId: string;
  forcePathStyle: boolean;
}

export interface WebDavStorageConfig {
  baseUrl: string;
  username: string;
  prefix: string;
}

export interface PersistedStorageConfig {
  driver: StorageDriver;
  s3: S3StorageConfig;
  webdav: WebDavStorageConfig;
}

export interface StorageEnvLocks {
  STORAGE_DRIVER: boolean;
  STORAGE_ENCRYPTION_KEY: boolean;
  STORAGE_S3_ENDPOINT: boolean;
  STORAGE_S3_REGION: boolean;
  STORAGE_S3_BUCKET: boolean;
  STORAGE_S3_PREFIX: boolean;
  STORAGE_S3_ACCESS_KEY: boolean;
  STORAGE_S3_SECRET_KEY: boolean;
  STORAGE_S3_FORCE_PATH_STYLE: boolean;
  STORAGE_WEBDAV_URL: boolean;
  STORAGE_WEBDAV_USERNAME: boolean;
  STORAGE_WEBDAV_PASSWORD: boolean;
  STORAGE_WEBDAV_PREFIX: boolean;
}

export interface StoragePublicStatus {
  activeDriver: StorageDriver;
  encryptionAlgorithm: 'AES-256-GCM';
  encryptionRequiredForExternal: true;
  hasEncryptionKey: boolean;
  encryptionKeyFromEnv: boolean;
  encryptionKeyFingerprint: string | null;
  s3: S3StorageConfig;
  s3SecretSet: boolean;
  s3SecretFromEnv: boolean;
  s3SecretStoredInDb: boolean;
  s3SecretDecryptionUnavailable: boolean;
  webdav: WebDavStorageConfig;
  webdavPasswordSet: boolean;
  webdavPasswordFromEnv: boolean;
  webdavPasswordStoredInDb: boolean;
  webdavPasswordDecryptionUnavailable: boolean;
  secretVault: SecretVaultStatus;
  localStats: {
    uploadsCount: number;
    archivesCount: number;
    totalBytes: number;
  };
  envLocks: StorageEnvLocks;
}

export interface StorageTestResult {
  ok: true;
  driver: StorageDriver;
  latencyMs: number;
  encryptedRoundTripVerified: boolean;
  details: string;
}

export interface StorageMigrationReport {
  direction: 'local_to_remote' | 'remote_to_local';
  targetDriver: StorageDriver;
  totalFiles: number;
  migratedFiles: number;
  skippedExisting: number;
  failedFiles: number;
  removedSourceFiles: number;
  bytesTransferred: number;
  durationMs: number;
  errors: string[];
}

export const DATA_DIR = path.resolve(process.cwd(), 'data');
export const UPLOADS_DIR = path.resolve(DATA_DIR, 'uploads');
export const ARCHIVES_DIR = path.resolve(DATA_DIR, 'archives');
const STORAGE_CONFIG_PATH = path.resolve(DATA_DIR, 'storage-config.json');

// AES-256-GCM authenticated envelope format:
// [5B magic "ARCE1"][1B version 0x01][16B HKDF salt][12B GCM IV][16B GCM AuthTag][NB ciphertext]
const ENVELOPE_MAGIC = Buffer.from('ARCE1', 'ascii');
const ENVELOPE_VERSION = 0x01;
const SALT_LEN = 16;
const IV_LEN = 12;
const TAG_LEN = 16;
const HEADER_LEN = ENVELOPE_MAGIC.length + 1 + SALT_LEN + IV_LEN + TAG_LEN; // 50 bytes
const HKDF_INFO = Buffer.from('archivium-storage-aes256gcm-v1', 'utf8');
const HKDF_KEYNAME_INFO = Buffer.from('archivium-storage-keyname-v1', 'utf8');
const SCRYPT_DOMAIN_SALT = Buffer.from('archivium-master-key-scrypt-v1', 'utf8');

// Runtime connection secrets hydrated from AES-256-GCM encrypted DB entries (app_settings) on startup.
// Note: STORAGE_ENCRYPTION_KEY is strictly read from process.env.STORAGE_ENCRYPTION_KEY only.
let runtimeS3SecretKey = '';
let runtimeWebDavPassword = '';
let s3SecretStoredInDb = false;
let s3SecretDecryptionUnavailable = false;
let webdavPasswordStoredInDb = false;
let webdavPasswordDecryptionUnavailable = false;

function isEnvSet(name: string): boolean {
  const val = process.env[name];
  return typeof val === 'string' && val.trim().length > 0;
}

export function getStorageEnvLocks(): StorageEnvLocks {
  return {
    STORAGE_DRIVER: isEnvSet('STORAGE_DRIVER'),
    STORAGE_ENCRYPTION_KEY: isEnvSet('STORAGE_ENCRYPTION_KEY'),
    STORAGE_S3_ENDPOINT: isEnvSet('STORAGE_S3_ENDPOINT'),
    STORAGE_S3_REGION: isEnvSet('STORAGE_S3_REGION'),
    STORAGE_S3_BUCKET: isEnvSet('STORAGE_S3_BUCKET'),
    STORAGE_S3_PREFIX: isEnvSet('STORAGE_S3_PREFIX'),
    STORAGE_S3_ACCESS_KEY: isEnvSet('STORAGE_S3_ACCESS_KEY'),
    STORAGE_S3_SECRET_KEY: isEnvSet('STORAGE_S3_SECRET_KEY'),
    STORAGE_S3_FORCE_PATH_STYLE: isEnvSet('STORAGE_S3_FORCE_PATH_STYLE'),
    STORAGE_WEBDAV_URL: isEnvSet('STORAGE_WEBDAV_URL'),
    STORAGE_WEBDAV_USERNAME: isEnvSet('STORAGE_WEBDAV_USERNAME'),
    STORAGE_WEBDAV_PASSWORD: isEnvSet('STORAGE_WEBDAV_PASSWORD'),
    STORAGE_WEBDAV_PREFIX: isEnvSet('STORAGE_WEBDAV_PREFIX'),
  };
}

export function generateStorageEncryptionKeyHex(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function setRuntimeS3SecretKey(secret: string): void {
  if (secret.length > 0) {
    runtimeS3SecretKey = secret;
    s3SecretDecryptionUnavailable = false;
  }
}

export function setRuntimeWebDavPassword(password: string): void {
  if (password.length > 0) {
    runtimeWebDavPassword = password;
    webdavPasswordDecryptionUnavailable = false;
  }
}

export function clearRuntimeStorageSecrets(): void {
  runtimeS3SecretKey = '';
  runtimeWebDavPassword = '';
  s3SecretStoredInDb = false;
  s3SecretDecryptionUnavailable = false;
  webdavPasswordStoredInDb = false;
  webdavPasswordDecryptionUnavailable = false;
}

export async function hydrateStorageSecretsFromDb(db: DbAdapter): Promise<void> {
  try {
    const [s3State, webdavState] = await Promise.all([
      getDbEncryptedAppSecret(db, 'STORAGE_S3_SECRET_KEY'),
      getDbEncryptedAppSecret(db, 'STORAGE_WEBDAV_PASSWORD'),
    ]);
    s3SecretStoredInDb = s3State.storedInDb;
    s3SecretDecryptionUnavailable = !s3State.fromEnv && s3State.decryptionUnavailable;
    runtimeS3SecretKey = !s3State.fromEnv && s3State.value ? s3State.value : '';

    webdavPasswordStoredInDb = webdavState.storedInDb;
    webdavPasswordDecryptionUnavailable = !webdavState.fromEnv && webdavState.decryptionUnavailable;
    runtimeWebDavPassword = !webdavState.fromEnv && webdavState.value ? webdavState.value : '';
  } catch (err) {
    console.warn('Could not hydrate encrypted storage secrets from database:', err);
  }
}

export async function saveStorageSecretsToDb(
  db: DbAdapter,
  secrets: { s3SecretKey?: string | null; webdavPassword?: string | null }
): Promise<void> {
  if (secrets.s3SecretKey !== undefined) {
    if (secrets.s3SecretKey && secrets.s3SecretKey.length > 0) {
      await setDbEncryptedAppSecret(db, 'STORAGE_S3_SECRET_KEY', secrets.s3SecretKey);
      runtimeS3SecretKey = secrets.s3SecretKey;
      s3SecretStoredInDb = true;
      s3SecretDecryptionUnavailable = false;
    } else if (secrets.s3SecretKey === null || secrets.s3SecretKey === '') {
      await setDbEncryptedAppSecret(db, 'STORAGE_S3_SECRET_KEY', null);
      runtimeS3SecretKey = '';
      s3SecretStoredInDb = false;
      s3SecretDecryptionUnavailable = false;
    }
  }
  if (secrets.webdavPassword !== undefined) {
    if (secrets.webdavPassword && secrets.webdavPassword.length > 0) {
      await setDbEncryptedAppSecret(db, 'STORAGE_WEBDAV_PASSWORD', secrets.webdavPassword);
      runtimeWebDavPassword = secrets.webdavPassword;
      webdavPasswordStoredInDb = true;
      webdavPasswordDecryptionUnavailable = false;
    } else if (secrets.webdavPassword === null || secrets.webdavPassword === '') {
      await setDbEncryptedAppSecret(db, 'STORAGE_WEBDAV_PASSWORD', null);
      runtimeWebDavPassword = '';
      webdavPasswordStoredInDb = false;
      webdavPasswordDecryptionUnavailable = false;
    }
  }
}

function getEffectiveRawEncryptionKey(): string {
  if (isEnvSet('STORAGE_ENCRYPTION_KEY')) {
    return process.env.STORAGE_ENCRYPTION_KEY!.trim();
  }
  return '';
}

function getEffectiveS3SecretKey(overrideSecret?: string): string {
  if (overrideSecret && overrideSecret.length > 0) {
    return overrideSecret;
  }
  if (isEnvSet('STORAGE_S3_SECRET_KEY')) {
    return process.env.STORAGE_S3_SECRET_KEY!;
  }
  return runtimeS3SecretKey;
}

function getEffectiveWebDavPassword(overridePassword?: string): string {
  if (overridePassword && overridePassword.length > 0) {
    return overridePassword;
  }
  if (isEnvSet('STORAGE_WEBDAV_PASSWORD')) {
    return process.env.STORAGE_WEBDAV_PASSWORD!;
  }
  return runtimeWebDavPassword;
}

export function deriveMasterKey32(rawKey: string): Buffer {
  const trimmed = rawKey.trim();
  if (!trimmed) {
    throw new Error(
      'Die Umgebungsvariable STORAGE_ENCRYPTION_KEY fehlt. Bitte setzen Sie einen AES-256-Schlüssel (64 Hex-Zeichen) in Ihrer .env oder Docker-Konfiguration und starten Sie Archivium neu.'
    );
  }
  // 1. Exact 64-char hex = 32 bytes (256-bit)
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  // 2. Base64-encoded 32 bytes (with optional "base64:" prefix)
  const b64Candidate = trimmed.startsWith('base64:') ? trimmed.slice(7).trim() : trimmed;
  if (/^[A-Za-z0-9+/]{43}=?$/.test(b64Candidate) || /^[A-Za-z0-9+/]{44}$/.test(b64Candidate)) {
    const decoded = Buffer.from(b64Candidate, 'base64');
    if (decoded.length === 32) {
      return decoded;
    }
  }
  // 3. High-entropy passphrase (>= 16 chars) deterministically stretched via scrypt
  if (trimmed.length < 16) {
    throw new Error(
      'STORAGE_ENCRYPTION_KEY ist ungültig: Der AES-256-Schlüssel muss ein 64-stelliger Hex-Schlüssel (256 Bit), ein 32-Byte Base64-Schlüssel oder eine Passphrase mit mindestens 16 Zeichen sein.'
    );
  }
  return crypto.scryptSync(trimmed, SCRYPT_DOMAIN_SALT, 32, { N: 16384, r: 8, p: 1 });
}

export function getEncryptionKeyFingerprint(): string | null {
  const raw = getEffectiveRawEncryptionKey();
  if (!raw) return null;
  try {
    const key32 = deriveMasterKey32(raw);
    return crypto.createHash('sha256').update(key32).digest('hex').slice(0, 12).toUpperCase();
  } catch {
    return null;
  }
}

export function encryptStorageBuffer(plaintext: Buffer, masterKey32: Buffer): Buffer {
  if (masterKey32.length !== 32) {
    throw new Error('Ungültige AES-256-Schlüssellänge (erwartet 32 Bytes).');
  }
  const salt = crypto.randomBytes(SALT_LEN);
  const fileKey = Buffer.from(crypto.hkdfSync('sha256', masterKey32, salt, HKDF_INFO, 32));
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv('aes-256-gcm', fileKey, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return Buffer.concat([
    ENVELOPE_MAGIC,
    Buffer.from([ENVELOPE_VERSION]),
    salt,
    iv,
    authTag,
    encrypted,
  ]);
}

export function decryptStorageBuffer(envelope: Buffer, masterKey32: Buffer): Buffer {
  if (masterKey32.length !== 32) {
    throw new Error('Ungültige AES-256-Schlüssellänge (erwartet 32 Bytes).');
  }
  if (envelope.length < HEADER_LEN) {
    throw new Error('Verschlüsselte Datei ist beschädigt oder unvollständig.');
  }
  const magic = envelope.subarray(0, 5);
  if (!magic.equals(ENVELOPE_MAGIC)) {
    throw new Error('Unbekanntes Verschlüsselungsformat (kein gültiger Archivium AES-256 Header).');
  }
  const version = envelope[5];
  if (version !== ENVELOPE_VERSION) {
    throw new Error(`Nicht unterstützte Verschlüsselungsversion: ${version}.`);
  }
  const salt = envelope.subarray(6, 6 + SALT_LEN);
  const iv = envelope.subarray(6 + SALT_LEN, 6 + SALT_LEN + IV_LEN);
  const authTag = envelope.subarray(6 + SALT_LEN + IV_LEN, HEADER_LEN);
  const ciphertext = envelope.subarray(HEADER_LEN);

  const fileKey = Buffer.from(crypto.hkdfSync('sha256', masterKey32, salt, HKDF_INFO, 32));
  const decipher = crypto.createDecipheriv('aes-256-gcm', fileKey, iv);
  decipher.setAuthTag(authTag);

  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new Error(
      'AES-256-Entschlüsselung fehlgeschlagen — falscher STORAGE_ENCRYPTION_KEY oder manipulierte Datei.'
    );
  }
}

export function isEncryptedEnvelope(buf: Buffer): boolean {
  return buf.length >= HEADER_LEN && buf.subarray(0, 5).equals(ENVELOPE_MAGIC);
}

// --- Non-secret Config Persistence (ENV overrides persisted file) ---

function normalizePrefix(raw: string): string {
  const cleaned = (raw || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');
  if (!cleaned) return '';
  if (cleaned.includes('..')) {
    throw new Error('Speicher-Präfix darf kein ".." enthalten.');
  }
  if (!/^[a-zA-Z0-9._/-]{1,180}$/.test(cleaned)) {
    throw new Error('Speicher-Präfix enthält unzulässige Zeichen.');
  }
  return cleaned;
}

function getDefaultStorageConfig(): PersistedStorageConfig {
  return {
    driver: 'local',
    s3: {
      endpoint: '',
      region: 'fsn1',
      bucket: '',
      prefix: 'archivium',
      accessKeyId: '',
      forcePathStyle: true,
    },
    webdav: {
      baseUrl: '',
      username: '',
      prefix: 'archivium',
    },
  };
}

export function loadPersistedStorageConfig(): PersistedStorageConfig {
  const defaults = getDefaultStorageConfig();
  let fileCfg: Partial<PersistedStorageConfig> = {};
  try {
    if (fs.existsSync(STORAGE_CONFIG_PATH)) {
      const raw = fs.readFileSync(STORAGE_CONFIG_PATH, 'utf-8');
      fileCfg = JSON.parse(raw) as Partial<PersistedStorageConfig>;
    }
  } catch {
    // ignore corrupt config file and use defaults
  }

  const rawDriver = (process.env.STORAGE_DRIVER || fileCfg.driver || 'local').trim().toLowerCase();
  const driver: StorageDriver =
    rawDriver === 's3' || rawDriver === 'webdav' ? rawDriver : 'local';

  const forcePathEnv = process.env.STORAGE_S3_FORCE_PATH_STYLE;
  const forcePathStyle =
    typeof forcePathEnv === 'string' && forcePathEnv.trim().length > 0
      ? forcePathEnv.trim().toLowerCase() !== 'false'
      : fileCfg.s3?.forcePathStyle ?? true;

  return {
    driver,
    s3: {
      endpoint: (process.env.STORAGE_S3_ENDPOINT || fileCfg.s3?.endpoint || '').trim().replace(/\/+$/, ''),
      region: (process.env.STORAGE_S3_REGION || fileCfg.s3?.region || 'fsn1').trim() || 'fsn1',
      bucket: (process.env.STORAGE_S3_BUCKET || fileCfg.s3?.bucket || '').trim(),
      prefix: (process.env.STORAGE_S3_PREFIX ?? fileCfg.s3?.prefix ?? 'archivium')
        .trim()
        .replace(/^\/+|\/+$/g, ''),
      accessKeyId: (process.env.STORAGE_S3_ACCESS_KEY || fileCfg.s3?.accessKeyId || '').trim(),
      forcePathStyle,
    },
    webdav: {
      baseUrl: (process.env.STORAGE_WEBDAV_URL || fileCfg.webdav?.baseUrl || '').trim().replace(/\/+$/, ''),
      username: (process.env.STORAGE_WEBDAV_USERNAME || fileCfg.webdav?.username || '').trim(),
      prefix: (process.env.STORAGE_WEBDAV_PREFIX ?? fileCfg.webdav?.prefix ?? 'archivium')
        .trim()
        .replace(/^\/+|\/+$/g, ''),
    },
  };
}

export function savePersistedStorageConfig(next: PersistedStorageConfig): PersistedStorageConfig {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const sanitized: PersistedStorageConfig = {
    driver: next.driver === 's3' || next.driver === 'webdav' ? next.driver : 'local',
    s3: {
      endpoint: next.s3.endpoint.trim().replace(/\/+$/, ''),
      region: next.s3.region.trim() || 'fsn1',
      bucket: next.s3.bucket.trim(),
      prefix: normalizePrefix(next.s3.prefix),
      accessKeyId: next.s3.accessKeyId.trim(),
      forcePathStyle: Boolean(next.s3.forcePathStyle),
    },
    webdav: {
      baseUrl: next.webdav.baseUrl.trim().replace(/\/+$/, ''),
      username: next.webdav.username.trim(),
      prefix: normalizePrefix(next.webdav.prefix),
    },
  };
  fs.writeFileSync(STORAGE_CONFIG_PATH, JSON.stringify(sanitized, null, 2), 'utf-8');
  return loadPersistedStorageConfig();
}

function getLocalStorageStats(): { uploadsCount: number; archivesCount: number; totalBytes: number } {
  let uploadsCount = 0;
  let archivesCount = 0;
  let totalBytes = 0;

  const scanDir = (dir: string, isUpload: boolean) => {
    if (!fs.existsSync(dir)) return;
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const full = path.join(dir, entry.name);
        try {
          const st = fs.statSync(full);
          totalBytes += st.size;
          if (isUpload) uploadsCount += 1;
          else archivesCount += 1;
        } catch {
          // skip unreadable file
        }
      }
    } catch {
      // ignore dir read errors
    }
  };

  scanDir(UPLOADS_DIR, true);
  scanDir(ARCHIVES_DIR, false);

  return { uploadsCount, archivesCount, totalBytes };
}

export function getStoragePublicStatus(): StoragePublicStatus {
  const cfg = loadPersistedStorageConfig();
  const envLocks = getStorageEnvLocks();
  const fingerprint = getEncryptionKeyFingerprint();
  const hasEncryptionKey = Boolean(envLocks.STORAGE_ENCRYPTION_KEY && fingerprint);
  const s3SecretSet = Boolean(getEffectiveS3SecretKey());
  const webdavPasswordSet = Boolean(getEffectiveWebDavPassword());

  return {
    activeDriver: cfg.driver,
    encryptionAlgorithm: 'AES-256-GCM',
    encryptionRequiredForExternal: true,
    hasEncryptionKey,
    encryptionKeyFromEnv: envLocks.STORAGE_ENCRYPTION_KEY,
    encryptionKeyFingerprint: fingerprint,
    s3: cfg.s3,
    s3SecretSet,
    s3SecretFromEnv: envLocks.STORAGE_S3_SECRET_KEY,
    s3SecretStoredInDb,
    s3SecretDecryptionUnavailable: !envLocks.STORAGE_S3_SECRET_KEY && s3SecretDecryptionUnavailable,
    webdav: cfg.webdav,
    webdavPasswordSet,
    webdavPasswordFromEnv: envLocks.STORAGE_WEBDAV_PASSWORD,
    webdavPasswordStoredInDb,
    webdavPasswordDecryptionUnavailable:
      !envLocks.STORAGE_WEBDAV_PASSWORD && webdavPasswordDecryptionUnavailable,
    secretVault: getSecretVaultStatus(),
    localStats: getLocalStorageStats(),
    envLocks,
  };
}

// --- SSRF-Safe Endpoint Validation ---

function isLinkLocalMetadataIp(ipRaw: string): boolean {
  const ip = ipRaw.trim().toLowerCase();
  if (ip.startsWith('::ffff:')) return isLinkLocalMetadataIp(ip.slice(7));
  if (/^169\.254\./.test(ip)) return true;
  if (/^fe[89ab][0-9a-f]:/i.test(ip)) return true;
  return false;
}

function isPrivateOrLoopbackIp(ipRaw: string): boolean {
  const ip = ipRaw.trim().toLowerCase();
  if (!ip) return true;
  if (ip === '::1' || ip === '::' || ip === '0.0.0.0') return true;
  if (ip.startsWith('::ffff:')) return isPrivateOrLoopbackIp(ip.slice(7));
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map((n) => Number(n));
    if (parts.length !== 4) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    if (ip === '::1' || ip === '::') return true;
    if (/^f[cd][0-9a-f]{2}:/i.test(ip)) return true;
    if (/^fe[89ab][0-9a-f]:/i.test(ip)) return true;
    if (/^ff[0-9a-f]{2}:/i.test(ip)) return true;
    return false;
  }
  return true;
}

export async function assertSafeStorageEndpointUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Ungültige Speicher-Endpunkt-URL.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Speicher-Endpunkte erlauben ausschließlich http:// oder https://.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Zugangsdaten gehören in die separaten Felder, nicht in die URL.');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) {
    throw new Error('Ungültiger Hostname in der Speicher-URL.');
  }
  // Always block cloud metadata hostnames regardless of any opt-in flag
  if (
    host === 'metadata.google.internal' ||
    host === 'metadata' ||
    /^169\.254\./.test(host) ||
    /^fe[89ab][0-9a-f]:/i.test(host)
  ) {
    throw new Error('Cloud-Metadaten-Adressen sind aus Sicherheitsgründen blockiert.');
  }

  const allowPrivate =
    (process.env.STORAGE_ALLOW_PRIVATE_ENDPOINTS || '').trim().toLowerCase() === 'true';

  if (!allowPrivate) {
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      throw new Error(
        'Lokale oder interne Speicher-Adressen sind aus Sicherheitsgründen blockiert (für lokales MinIO/Nextcloud im Heimnetz/Docker ggf. STORAGE_ALLOW_PRIVATE_ENDPOINTS=true in Server-ENV setzen).'
      );
    }
    if (net.isIP(host)) {
      if (isPrivateOrLoopbackIp(host)) {
        throw new Error(
          'Private oder lokale IP-Adressen sind für externe Speicher blockiert (für lokales MinIO/Nextcloud ggf. STORAGE_ALLOW_PRIVATE_ENDPOINTS=true setzen).'
        );
      }
      return parsed;
    }
    try {
      const addresses = await dns.lookup(host, { all: true, verbatim: true });
      for (const addr of addresses) {
        if (isLinkLocalMetadataIp(addr.address) || isPrivateOrLoopbackIp(addr.address)) {
          throw new Error(
            'Der angegebene Speicher-Host verweist auf eine interne/private IP-Adresse und wurde blockiert.'
          );
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('blockiert')) {
        throw err;
      }
      throw new Error(`Speicher-Host "${host}" konnte per DNS nicht aufgelöst werden.`);
    }
  } else {
    // Even with STORAGE_ALLOW_PRIVATE_ENDPOINTS=true, still block link-local metadata IPs via DNS
    if (!net.isIP(host)) {
      try {
        const addresses = await dns.lookup(host, { all: true, verbatim: true });
        for (const addr of addresses) {
          if (isLinkLocalMetadataIp(addr.address)) {
            throw new Error('Cloud-Metadaten-Adressen sind aus Sicherheitsgründen blockiert.');
          }
        }
      } catch (err) {
        if (err instanceof Error && err.message.includes('blockiert')) {
          throw err;
        }
      }
    }
  }

  return parsed;
}

// --- Local Path Helpers ---

export function resolveSafeLocalPath(category: StorageCategory, filename: string): string | null {
  const base = path.basename(filename || '');
  if (!base || base === '.' || base === '..') return null;
  const dir = category === 'uploads' ? UPLOADS_DIR : ARCHIVES_DIR;
  const resolved = path.resolve(dir, base);
  if (!resolved.startsWith(dir + path.sep)) return null;
  return resolved;
}

/**
 * Builds an opaque, metadata-free object key for external storage (S3 / WebDAV).
 * Uses a master-key-derived HKDF subkey + HMAC-SHA256 so that neither original filenames,
 * nor file extensions (.pdf, .jpg, .png), nor document IDs, nor upload/archive categories
 * can ever be inferred by inspecting the remote bucket or WebDAV directory.
 */
export function buildOpaqueRemoteObjectKey(
  prefix: string,
  category: StorageCategory,
  filename: string,
  masterKey32: Buffer
): string {
  const safeName = path.basename(filename || '');
  if (!safeName || safeName === '.' || safeName === '..') {
    throw new Error('Ungültiger Dateiname.');
  }
  const namingKey = Buffer.from(
    crypto.hkdfSync('sha256', masterKey32, Buffer.alloc(0), HKDF_KEYNAME_INFO, 32)
  );
  const digest = crypto
    .createHmac('sha256', namingKey)
    .update(`${category}/${safeName}`, 'utf8')
    .digest('hex');
  const shard = digest.slice(0, 2);
  const cleanPrefix = prefix.replace(/^\/+|\/+$/g, '');
  const parts = [cleanPrefix, 'objects', shard, `${digest}.bin`].filter(Boolean);
  return parts.join('/');
}

/** Legacy object key format (read/delete fallback for objects uploaded prior to opaque naming) */
function buildLegacyRemoteObjectKey(
  prefix: string,
  category: StorageCategory,
  filename: string
): string {
  const safeName = path.basename(filename || '');
  if (!safeName || safeName === '.' || safeName === '..') {
    throw new Error('Ungültiger Dateiname.');
  }
  const encryptedName = safeName.endsWith('.enc') ? safeName : `${safeName}.enc`;
  const parts = [prefix.replace(/^\/+|\/+$/g, ''), category, encryptedName].filter(Boolean);
  return parts.join('/');
}

// --- Pure Native AWS Signature Version 4 S3 Client (Hetzner Object Storage & MinIO compatible) ---

function encodeRfc3986(str: string): string {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) =>
    `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function encodeS3Path(rawPath: string): string {
  return rawPath
    .split('/')
    .map((segment) => encodeRfc3986(segment))
    .join('/');
}

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function validateS3Config(cfg: S3StorageConfig, secretKey: string): void {
  if (!cfg.endpoint.trim()) {
    throw new Error('Bitte einen S3-Endpunkt angeben (z. B. https://fsn1.your-objectstorage.com).');
  }
  if (!cfg.bucket.trim() || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(cfg.bucket.trim())) {
    throw new Error(
      'Ungültiger S3-Bucket-Name (3–63 Zeichen, nur Kleinbuchstaben, Ziffern, Punkte und Bindestriche).'
    );
  }
  if (!cfg.region.trim() || !/^[a-zA-Z0-9_-]{1,64}$/.test(cfg.region.trim())) {
    throw new Error('Bitte eine gültige S3-Region angeben (z. B. fsn1, nbg1, hel1 oder us-east-1).');
  }
  if (!cfg.accessKeyId.trim()) {
    throw new Error('Bitte eine S3 Access Key ID angeben.');
  }
  if (!secretKey) {
    throw new Error('Kein S3 Secret Access Key (STORAGE_S3_SECRET_KEY) konfiguriert.');
  }
}

async function signedS3Request(params: {
  cfg: S3StorageConfig;
  secretKey: string;
  method: 'GET' | 'PUT' | 'HEAD' | 'DELETE';
  objectKey?: string;
  body?: Buffer;
  contentType?: string;
  timeoutMs?: number;
}): Promise<Response> {
  const { cfg, secretKey, method, objectKey, body, contentType, timeoutMs = 30_000 } = params;
  validateS3Config(cfg, secretKey);

  const baseUrl = await assertSafeStorageEndpointUrl(cfg.endpoint);
  const cleanBucket = cfg.bucket.trim();
  const cleanRegion = cfg.region.trim();
  const basePath = baseUrl.pathname.replace(/\/+$/, '');

  let targetUrl: URL;
  let canonicalUri: string;

  if (cfg.forcePathStyle) {
    const rawPath = objectKey
      ? `${basePath}/${cleanBucket}/${objectKey}`
      : `${basePath}/${cleanBucket}`;
    canonicalUri = encodeS3Path(rawPath).replace(/\/{2,}/g, '/');
    targetUrl = new URL(`${baseUrl.origin}${canonicalUri}`);
  } else {
    const rawPath = objectKey ? `${basePath}/${objectKey}` : `${basePath}/`;
    canonicalUri = encodeS3Path(rawPath).replace(/\/{2,}/g, '/');
    if (!canonicalUri.startsWith('/')) canonicalUri = `/${canonicalUri}`;
    targetUrl = new URL(`${baseUrl.protocol}//${cleanBucket}.${baseUrl.host}${canonicalUri}`);
  }

  const now = new Date();
  const amzDate = now
    .toISOString()
    .replace(/[:-]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  const dateStamp = amzDate.slice(0, 8);

  const payloadBuf = body ?? Buffer.alloc(0);
  const payloadHash = sha256Hex(payloadBuf);

  const hostHeader = targetUrl.host;
  const headersMap: Record<string, string> = {
    host: hostHeader,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (contentType) {
    headersMap['content-type'] = contentType;
  }

  const sortedHeaderKeys = Object.keys(headersMap).sort();
  const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${headersMap[k]}\n`).join('');
  const signedHeaders = sortedHeaderKeys.join(';');

  const canonicalRequest = [
    method,
    canonicalUri,
    '', // canonical query string (none)
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${cleanRegion}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${secretKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, cleanRegion);
  const kService = hmacSha256(kRegion, 's3');
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto
    .createHmac('sha256', kSigning)
    .update(stringToSign, 'utf8')
    .digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId.trim()}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const fetchHeaders: Record<string, string> = {
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    Authorization: authorization,
  };
  if (contentType) {
    fetchHeaders['Content-Type'] = contentType;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(targetUrl.toString(), {
      method,
      headers: fetchHeaders,
      body: method === 'PUT' ? new Uint8Array(payloadBuf) : undefined,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function s3PutEncrypted(
  cfg: S3StorageConfig,
  secretKey: string,
  objectKey: string,
  encryptedBuf: Buffer
): Promise<void> {
  const res = await signedS3Request({
    cfg,
    secretKey,
    method: 'PUT',
    objectKey,
    body: encryptedBuf,
    contentType: 'application/octet-stream',
  });
  if (!res.ok) {
    const errText = (await res.text().catch(() => '')).slice(0, 300);
    throw new Error(`S3 Upload fehlgeschlagen (HTTP ${res.status}): ${errText || res.statusText}`);
  }
}

async function s3GetEncrypted(
  cfg: S3StorageConfig,
  secretKey: string,
  objectKey: string
): Promise<Buffer | null> {
  const res = await signedS3Request({
    cfg,
    secretKey,
    method: 'GET',
    objectKey,
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const errText = (await res.text().catch(() => '')).slice(0, 300);
    throw new Error(`S3 Download fehlgeschlagen (HTTP ${res.status}): ${errText || res.statusText}`);
  }
  const ab = await res.arrayBuffer();
  return Buffer.from(ab);
}

async function s3HeadObject(
  cfg: S3StorageConfig,
  secretKey: string,
  objectKey: string
): Promise<boolean> {
  const res = await signedS3Request({
    cfg,
    secretKey,
    method: 'HEAD',
    objectKey,
  });
  if (res.status === 404) return false;
  if (res.ok) return true;
  throw new Error(`S3 HEAD fehlgeschlagen (HTTP ${res.status}).`);
}

async function s3DeleteObject(
  cfg: S3StorageConfig,
  secretKey: string,
  objectKey: string
): Promise<void> {
  const res = await signedS3Request({
    cfg,
    secretKey,
    method: 'DELETE',
    objectKey,
  });
  if (res.status === 404 || res.ok) return;
  const errText = (await res.text().catch(() => '')).slice(0, 300);
  throw new Error(`S3 Löschen fehlgeschlagen (HTTP ${res.status}): ${errText || res.statusText}`);
}

// --- Pure Native WebDAV Client (Nextcloud, Hetzner Storage Box, Synology, Apache/Nginx) ---

function validateWebDavConfig(cfg: WebDavStorageConfig, password: string): void {
  if (!cfg.baseUrl.trim()) {
    throw new Error('Bitte eine WebDAV-Basis-URL angeben.');
  }
  if (!cfg.username.trim()) {
    throw new Error('Bitte einen WebDAV-Benutzernamen angeben.');
  }
  if (!password) {
    throw new Error('Kein WebDAV-Passwort (STORAGE_WEBDAV_PASSWORD) konfiguriert.');
  }
}

function buildWebDavAuthHeader(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;
}

function joinWebDavUrl(baseUrl: URL, relPath: string): string {
  const cleanBase = `${baseUrl.origin}${baseUrl.pathname.replace(/\/+$/, '')}`;
  const encodedRel = relPath
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return encodedRel ? `${cleanBase}/${encodedRel}` : cleanBase;
}

async function webdavRequest(params: {
  baseUrl: URL;
  username: string;
  password: string;
  method: string;
  relPath: string;
  body?: Buffer;
  contentType?: string;
  timeoutMs?: number;
}): Promise<Response> {
  const { baseUrl, username, password, method, relPath, body, contentType, timeoutMs = 30_000 } =
    params;
  const url = joinWebDavUrl(baseUrl, relPath);
  const headers: Record<string, string> = {
    Authorization: buildWebDavAuthHeader(username, password),
  };
  if (contentType) {
    headers['Content-Type'] = contentType;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method,
      headers,
      body: body ? new Uint8Array(body) : undefined,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function webdavEnsureParentDirs(
  baseUrl: URL,
  username: string,
  password: string,
  objectKey: string
): Promise<void> {
  const parts = objectKey.split('/').filter(Boolean);
  parts.pop(); // remove filename
  let current = '';
  for (const seg of parts) {
    current = current ? `${current}/${seg}` : seg;
    const res = await webdavRequest({
      baseUrl,
      username,
      password,
      method: 'MKCOL',
      relPath: current,
    });
    // 201 Created, 405 Method Not Allowed (already exists), 301/302 (already exists)
    if (!res.ok && res.status !== 405 && res.status !== 301 && res.status !== 302 && res.status !== 409) {
      throw new Error(`WebDAV Verzeichnis "${current}" konnte nicht erstellt werden (HTTP ${res.status}).`);
    }
  }
}

async function webdavPutEncrypted(
  cfg: WebDavStorageConfig,
  password: string,
  objectKey: string,
  encryptedBuf: Buffer
): Promise<void> {
  validateWebDavConfig(cfg, password);
  const baseUrl = await assertSafeStorageEndpointUrl(cfg.baseUrl);
  await webdavEnsureParentDirs(baseUrl, cfg.username.trim(), password, objectKey);
  const res = await webdavRequest({
    baseUrl,
    username: cfg.username.trim(),
    password,
    method: 'PUT',
    relPath: objectKey,
    body: encryptedBuf,
    contentType: 'application/octet-stream',
  });
  if (!res.ok && res.status !== 201 && res.status !== 204) {
    const errText = (await res.text().catch(() => '')).slice(0, 300);
    throw new Error(`WebDAV Upload fehlgeschlagen (HTTP ${res.status}): ${errText || res.statusText}`);
  }
}

async function webdavGetEncrypted(
  cfg: WebDavStorageConfig,
  password: string,
  objectKey: string
): Promise<Buffer | null> {
  validateWebDavConfig(cfg, password);
  const baseUrl = await assertSafeStorageEndpointUrl(cfg.baseUrl);
  const res = await webdavRequest({
    baseUrl,
    username: cfg.username.trim(),
    password,
    method: 'GET',
    relPath: objectKey,
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const errText = (await res.text().catch(() => '')).slice(0, 300);
    throw new Error(`WebDAV Download fehlgeschlagen (HTTP ${res.status}): ${errText || res.statusText}`);
  }
  const ab = await res.arrayBuffer();
  return Buffer.from(ab);
}

async function webdavHeadObject(
  cfg: WebDavStorageConfig,
  password: string,
  objectKey: string
): Promise<boolean> {
  validateWebDavConfig(cfg, password);
  const baseUrl = await assertSafeStorageEndpointUrl(cfg.baseUrl);
  const res = await webdavRequest({
    baseUrl,
    username: cfg.username.trim(),
    password,
    method: 'HEAD',
    relPath: objectKey,
  });
  if (res.status === 404) return false;
  if (res.ok) return true;
  throw new Error(`WebDAV HEAD fehlgeschlagen (HTTP ${res.status}).`);
}

async function webdavDeleteObject(
  cfg: WebDavStorageConfig,
  password: string,
  objectKey: string
): Promise<void> {
  validateWebDavConfig(cfg, password);
  const baseUrl = await assertSafeStorageEndpointUrl(cfg.baseUrl);
  const res = await webdavRequest({
    baseUrl,
    username: cfg.username.trim(),
    password,
    method: 'DELETE',
    relPath: objectKey,
  });
  if (res.status === 404 || res.ok || res.status === 204) return;
  const errText = (await res.text().catch(() => '')).slice(0, 300);
  throw new Error(`WebDAV Löschen fehlgeschlagen (HTTP ${res.status}): ${errText || res.statusText}`);
}

// --- Connection & AES-256 Round-Trip Test ---

export async function testStorageConnection(params: {
  driver: StorageDriver;
  s3?: Partial<S3StorageConfig>;
  s3SecretKey?: string;
  webdav?: Partial<WebDavStorageConfig>;
  webdavPassword?: string;
}): Promise<StorageTestResult> {
  const startedAt = Date.now();
  const persisted = loadPersistedStorageConfig();

  if (params.driver === 'local') {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    fs.mkdirSync(ARCHIVES_DIR, { recursive: true });
    return {
      ok: true,
      driver: 'local',
      latencyMs: Date.now() - startedAt,
      encryptedRoundTripVerified: false,
      details: 'Lokale Speicherverzeichnisse (./data/uploads & ./data/archives) sind beschreibbar.',
    };
  }

  const rawKey = getEffectiveRawEncryptionKey();
  const masterKey32 = deriveMasterKey32(rawKey);
  const probePayload = Buffer.from(
    `archivium-aes256-probe:${crypto.randomUUID()}:${Date.now()}`,
    'utf8'
  );
  const encryptedProbe = encryptStorageBuffer(probePayload, masterKey32);
  const probeFilename = `_healthcheck-${crypto.randomUUID()}.bin`;

  if (params.driver === 's3') {
    const s3Cfg: S3StorageConfig = {
      endpoint: (params.s3?.endpoint ?? persisted.s3.endpoint).trim().replace(/\/+$/, ''),
      region: (params.s3?.region ?? persisted.s3.region).trim() || 'fsn1',
      bucket: (params.s3?.bucket ?? persisted.s3.bucket).trim(),
      prefix: normalizePrefix(params.s3?.prefix ?? persisted.s3.prefix),
      accessKeyId: (params.s3?.accessKeyId ?? persisted.s3.accessKeyId).trim(),
      forcePathStyle: params.s3?.forcePathStyle ?? persisted.s3.forcePathStyle,
    };
    const secretKey = getEffectiveS3SecretKey(params.s3SecretKey);
    validateS3Config(s3Cfg, secretKey);

    const objectKey = buildOpaqueRemoteObjectKey(s3Cfg.prefix, 'uploads', probeFilename, masterKey32);
    await s3PutEncrypted(s3Cfg, secretKey, objectKey, encryptedProbe);
    try {
      const downloaded = await s3GetEncrypted(s3Cfg, secretKey, objectKey);
      if (!downloaded || !isEncryptedEnvelope(downloaded)) {
        throw new Error('S3 Test-Objekt konnte nicht als verschlüsseltes Objekt gelesen werden.');
      }
      const decrypted = decryptStorageBuffer(downloaded, masterKey32);
      if (!decrypted.equals(probePayload)) {
        throw new Error('AES-256-GCM Entschlüsselungsprüfung nach S3-Upload fehlgeschlagen.');
      }
    } finally {
      await s3DeleteObject(s3Cfg, secretKey, objectKey).catch(() => {});
    }

    return {
      ok: true,
      driver: 's3',
      latencyMs: Date.now() - startedAt,
      encryptedRoundTripVerified: true,
      details: `S3-Bucket „${s3Cfg.bucket}“ (${s3Cfg.region}) erfolgreich getestet — AES-256-GCM & anonymisierte Objektnamen verifiziert.`,
    };
  }

  // WebDAV
  const webdavCfg: WebDavStorageConfig = {
    baseUrl: (params.webdav?.baseUrl ?? persisted.webdav.baseUrl).trim().replace(/\/+$/, ''),
    username: (params.webdav?.username ?? persisted.webdav.username).trim(),
    prefix: normalizePrefix(params.webdav?.prefix ?? persisted.webdav.prefix),
  };
  const password = getEffectiveWebDavPassword(params.webdavPassword);
  validateWebDavConfig(webdavCfg, password);

  const objectKey = buildOpaqueRemoteObjectKey(
    webdavCfg.prefix,
    'uploads',
    probeFilename,
    masterKey32
  );
  await webdavPutEncrypted(webdavCfg, password, objectKey, encryptedProbe);
  try {
    const downloaded = await webdavGetEncrypted(webdavCfg, password, objectKey);
    if (!downloaded || !isEncryptedEnvelope(downloaded)) {
      throw new Error('WebDAV Test-Objekt konnte nicht als verschlüsseltes Objekt gelesen werden.');
    }
    const decrypted = decryptStorageBuffer(downloaded, masterKey32);
    if (!decrypted.equals(probePayload)) {
      throw new Error('AES-256-GCM Entschlüsselungsprüfung nach WebDAV-Upload fehlgeschlagen.');
    }
  } finally {
    await webdavDeleteObject(webdavCfg, password, objectKey).catch(() => {});
  }

  return {
    ok: true,
    driver: 'webdav',
    latencyMs: Date.now() - startedAt,
    encryptedRoundTripVerified: true,
    details: `WebDAV-Ziel erfolgreich getestet — AES-256-GCM & anonymisierte Objektnamen verifiziert.`,
  };
}

// --- Unified Read / Write / Exists / Delete API ---

export async function storeDocumentFile(
  category: StorageCategory,
  filename: string,
  plaintext: Buffer
): Promise<void> {
  const cfg = loadPersistedStorageConfig();

  if (cfg.driver === 'local') {
    const dir = category === 'uploads' ? UPLOADS_DIR : ARCHIVES_DIR;
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const targetPath = resolveSafeLocalPath(category, filename);
    if (!targetPath) {
      throw new Error('Ungültiger lokaler Speicherpfad.');
    }
    fs.writeFileSync(targetPath, plaintext);
    return;
  }

  // Mandatory AES-256-GCM encryption for ALL external storage drivers
  const masterKey32 = deriveMasterKey32(getEffectiveRawEncryptionKey());
  const encrypted = encryptStorageBuffer(plaintext, masterKey32);

  if (cfg.driver === 's3') {
    const secretKey = getEffectiveS3SecretKey();
    const objectKey = buildOpaqueRemoteObjectKey(cfg.s3.prefix, category, filename, masterKey32);
    await s3PutEncrypted(cfg.s3, secretKey, objectKey, encrypted);
    return;
  }

  if (cfg.driver === 'webdav') {
    const password = getEffectiveWebDavPassword();
    const objectKey = buildOpaqueRemoteObjectKey(cfg.webdav.prefix, category, filename, masterKey32);
    await webdavPutEncrypted(cfg.webdav, password, objectKey, encrypted);
    return;
  }

  throw new Error(`Unbekannter Speichertreiber: ${cfg.driver}`);
}

export async function readDocumentFile(
  category: StorageCategory,
  filename: string
): Promise<Buffer | null> {
  const cfg = loadPersistedStorageConfig();

  // 1. Try active external backend first if configured
  if (cfg.driver === 's3') {
    const secretKey = getEffectiveS3SecretKey();
    const masterKey32 = deriveMasterKey32(getEffectiveRawEncryptionKey());
    const opaqueKey = buildOpaqueRemoteObjectKey(cfg.s3.prefix, category, filename, masterKey32);
    let encrypted = await s3GetEncrypted(cfg.s3, secretKey, opaqueKey);
    if (!encrypted) {
      const legacyKey = buildLegacyRemoteObjectKey(cfg.s3.prefix, category, filename);
      encrypted = await s3GetEncrypted(cfg.s3, secretKey, legacyKey);
    }
    if (encrypted) {
      return decryptStorageBuffer(encrypted, masterKey32);
    }
    // Graceful fallback to local disk if file hasn't been migrated yet
    const localPath = resolveSafeLocalPath(category, filename);
    if (localPath && fs.existsSync(localPath)) {
      return fs.readFileSync(localPath);
    }
    return null;
  }

  if (cfg.driver === 'webdav') {
    const password = getEffectiveWebDavPassword();
    const masterKey32 = deriveMasterKey32(getEffectiveRawEncryptionKey());
    const opaqueKey = buildOpaqueRemoteObjectKey(cfg.webdav.prefix, category, filename, masterKey32);
    let encrypted = await webdavGetEncrypted(cfg.webdav, password, opaqueKey);
    if (!encrypted) {
      const legacyKey = buildLegacyRemoteObjectKey(cfg.webdav.prefix, category, filename);
      encrypted = await webdavGetEncrypted(cfg.webdav, password, legacyKey);
    }
    if (encrypted) {
      return decryptStorageBuffer(encrypted, masterKey32);
    }
    const localPath = resolveSafeLocalPath(category, filename);
    if (localPath && fs.existsSync(localPath)) {
      return fs.readFileSync(localPath);
    }
    return null;
  }

  // 2. Local driver
  const localPath = resolveSafeLocalPath(category, filename);
  if (localPath && fs.existsSync(localPath)) {
    return fs.readFileSync(localPath);
  }
  return null;
}

export async function documentFileExists(
  category: StorageCategory,
  filename: string
): Promise<boolean> {
  const cfg = loadPersistedStorageConfig();

  if (cfg.driver === 's3') {
    try {
      const secretKey = getEffectiveS3SecretKey();
      const masterKey32 = deriveMasterKey32(getEffectiveRawEncryptionKey());
      const opaqueKey = buildOpaqueRemoteObjectKey(cfg.s3.prefix, category, filename, masterKey32);
      if (await s3HeadObject(cfg.s3, secretKey, opaqueKey)) return true;
      const legacyKey = buildLegacyRemoteObjectKey(cfg.s3.prefix, category, filename);
      if (await s3HeadObject(cfg.s3, secretKey, legacyKey)) return true;
    } catch {
      // fall through to local check
    }
  } else if (cfg.driver === 'webdav') {
    try {
      const password = getEffectiveWebDavPassword();
      const masterKey32 = deriveMasterKey32(getEffectiveRawEncryptionKey());
      const opaqueKey = buildOpaqueRemoteObjectKey(
        cfg.webdav.prefix,
        category,
        filename,
        masterKey32
      );
      if (await webdavHeadObject(cfg.webdav, password, opaqueKey)) return true;
      const legacyKey = buildLegacyRemoteObjectKey(cfg.webdav.prefix, category, filename);
      if (await webdavHeadObject(cfg.webdav, password, legacyKey)) return true;
    } catch {
      // fall through to local check
    }
  }

  const localPath = resolveSafeLocalPath(category, filename);
  return Boolean(localPath && fs.existsSync(localPath));
}

export async function deleteDocumentFile(
  category: StorageCategory,
  filename: string | null | undefined
): Promise<void> {
  if (!filename) return;
  const cfg = loadPersistedStorageConfig();

  if (cfg.driver === 's3') {
    try {
      const secretKey = getEffectiveS3SecretKey();
      const masterKey32 = deriveMasterKey32(getEffectiveRawEncryptionKey());
      const opaqueKey = buildOpaqueRemoteObjectKey(cfg.s3.prefix, category, filename, masterKey32);
      await s3DeleteObject(cfg.s3, secretKey, opaqueKey);
      const legacyKey = buildLegacyRemoteObjectKey(cfg.s3.prefix, category, filename);
      await s3DeleteObject(cfg.s3, secretKey, legacyKey).catch(() => {});
    } catch (err) {
      console.warn(`S3-Datei ${filename} konnte nicht gelöscht werden:`, err);
    }
  } else if (cfg.driver === 'webdav') {
    try {
      const password = getEffectiveWebDavPassword();
      const masterKey32 = deriveMasterKey32(getEffectiveRawEncryptionKey());
      const opaqueKey = buildOpaqueRemoteObjectKey(
        cfg.webdav.prefix,
        category,
        filename,
        masterKey32
      );
      await webdavDeleteObject(cfg.webdav, password, opaqueKey);
      const legacyKey = buildLegacyRemoteObjectKey(cfg.webdav.prefix, category, filename);
      await webdavDeleteObject(cfg.webdav, password, legacyKey).catch(() => {});
    } catch (err) {
      console.warn(`WebDAV-Datei ${filename} konnte nicht gelöscht werden:`, err);
    }
  }

  // Always remove local copy if one exists too
  const localPath = resolveSafeLocalPath(category, filename);
  if (localPath && fs.existsSync(localPath)) {
    try {
      fs.unlinkSync(localPath);
    } catch (err) {
      console.warn(`Lokale Datei ${filename} konnte nicht gelöscht werden:`, err);
    }
  }
}

// --- Live Storage Migration (Local <-> S3 / WebDAV with AES-256 Verification) ---

export async function migrateStorageFiles(
  db: DbAdapter,
  options: {
    direction: 'local_to_remote' | 'remote_to_local';
    remoteDriver?: 's3' | 'webdav';
    removeSourceAfterVerify?: boolean;
  }
): Promise<StorageMigrationReport> {
  const startedAt = Date.now();
  const cfg = loadPersistedStorageConfig();
  const remoteDriver: 's3' | 'webdav' =
    options.remoteDriver ?? (cfg.driver === 'webdav' ? 'webdav' : 's3');

  const masterKey32 = deriveMasterKey32(getEffectiveRawEncryptionKey());
  const s3Secret = remoteDriver === 's3' ? getEffectiveS3SecretKey() : '';
  const webdavPassword = remoteDriver === 'webdav' ? getEffectiveWebDavPassword() : '';

  if (remoteDriver === 's3') {
    validateS3Config(cfg.s3, s3Secret);
  } else {
    validateWebDavConfig(cfg.webdav, webdavPassword);
  }

  // Gather all referenced filenames from DB plus any files present on local disk
  const docRows = await db.query<{
    stored_filename: string | null;
    archive_filename: string | null;
  }>('SELECT stored_filename, archive_filename FROM documents');

  const workItems = new Map<string, { category: StorageCategory; filename: string }>();
  for (const row of docRows) {
    if (row.stored_filename) {
      const name = path.basename(row.stored_filename);
      workItems.set(`uploads:${name}`, { category: 'uploads', filename: name });
    }
    if (row.archive_filename) {
      const name = path.basename(row.archive_filename);
      workItems.set(`archives:${name}`, { category: 'archives', filename: name });
    }
  }

  if (options.direction === 'local_to_remote') {
    for (const [category, dir] of [
      ['uploads', UPLOADS_DIR],
      ['archives', ARCHIVES_DIR],
    ] as const) {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        workItems.set(`${category}:${entry.name}`, { category, filename: entry.name });
      }
    }
  }

  let migratedFiles = 0;
  let skippedExisting = 0;
  let failedFiles = 0;
  let removedSourceFiles = 0;
  let bytesTransferred = 0;
  const errors: string[] = [];

  for (const item of workItems.values()) {
    const localPath = resolveSafeLocalPath(item.category, item.filename);
    const objectKey =
      remoteDriver === 's3'
        ? buildOpaqueRemoteObjectKey(cfg.s3.prefix, item.category, item.filename, masterKey32)
        : buildOpaqueRemoteObjectKey(cfg.webdav.prefix, item.category, item.filename, masterKey32);
    const legacyKey =
      remoteDriver === 's3'
        ? buildLegacyRemoteObjectKey(cfg.s3.prefix, item.category, item.filename)
        : buildLegacyRemoteObjectKey(cfg.webdav.prefix, item.category, item.filename);

    try {
      if (options.direction === 'local_to_remote') {
        if (!localPath || !fs.existsSync(localPath)) {
          skippedExisting += 1;
          continue;
        }
        const alreadyRemote =
          remoteDriver === 's3'
            ? await s3HeadObject(cfg.s3, s3Secret, objectKey)
            : await webdavHeadObject(cfg.webdav, webdavPassword, objectKey);

        if (alreadyRemote) {
          skippedExisting += 1;
          if (options.removeSourceAfterVerify) {
            fs.unlinkSync(localPath);
            removedSourceFiles += 1;
          }
          continue;
        }

        const plaintext = fs.readFileSync(localPath);
        const encrypted = encryptStorageBuffer(plaintext, masterKey32);
        if (remoteDriver === 's3') {
          await s3PutEncrypted(cfg.s3, s3Secret, objectKey, encrypted);
        } else {
          await webdavPutEncrypted(cfg.webdav, webdavPassword, objectKey, encrypted);
        }

        migratedFiles += 1;
        bytesTransferred += encrypted.length;

        if (options.removeSourceAfterVerify) {
          const verified =
            remoteDriver === 's3'
              ? await s3HeadObject(cfg.s3, s3Secret, objectKey)
              : await webdavHeadObject(cfg.webdav, webdavPassword, objectKey);
          if (verified) {
            fs.unlinkSync(localPath);
            removedSourceFiles += 1;
          }
        }
      } else {
        // remote_to_local
        if (localPath && fs.existsSync(localPath)) {
          skippedExisting += 1;
          continue;
        }
        let usedKey = objectKey;
        let encrypted =
          remoteDriver === 's3'
            ? await s3GetEncrypted(cfg.s3, s3Secret, objectKey)
            : await webdavGetEncrypted(cfg.webdav, webdavPassword, objectKey);
        if (!encrypted) {
          usedKey = legacyKey;
          encrypted =
            remoteDriver === 's3'
              ? await s3GetEncrypted(cfg.s3, s3Secret, legacyKey)
              : await webdavGetEncrypted(cfg.webdav, webdavPassword, legacyKey);
        }
        if (!encrypted) {
          skippedExisting += 1;
          continue;
        }
        const plaintext = decryptStorageBuffer(encrypted, masterKey32);
        const dir = item.category === 'uploads' ? UPLOADS_DIR : ARCHIVES_DIR;
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
        }
        if (!localPath) {
          throw new Error(`Ungültiger Zielpfad für ${item.filename}`);
        }
        fs.writeFileSync(localPath, plaintext);
        migratedFiles += 1;
        bytesTransferred += plaintext.length;

        if (options.removeSourceAfterVerify) {
          if (remoteDriver === 's3') {
            await s3DeleteObject(cfg.s3, s3Secret, usedKey);
          } else {
            await webdavDeleteObject(cfg.webdav, webdavPassword, usedKey);
          }
          removedSourceFiles += 1;
        }
      }
    } catch (err: unknown) {
      failedFiles += 1;
      const msg = err instanceof Error ? err.message : String(err);
      if (errors.length < 20) {
        errors.push(`${item.category}/${item.filename}: ${msg}`);
      }
    }
  }

  return {
    direction: options.direction,
    targetDriver: options.direction === 'local_to_remote' ? remoteDriver : 'local',
    totalFiles: workItems.size,
    migratedFiles,
    skippedExisting,
    failedFiles,
    removedSourceFiles,
    bytesTransferred,
    durationMs: Date.now() - startedAt,
    errors,
  };
}
