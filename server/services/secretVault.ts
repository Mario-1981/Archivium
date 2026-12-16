import crypto from 'node:crypto';
import type { DbAdapter } from '../db/adapter.ts';

const ENVELOPE_PREFIX = 'ARCS1$';
const SALT_LEN = 16;
const IV_LEN = 12;
const TAG_LEN = 16;
const SCRYPT_MASTER_SALT = Buffer.from('archivium-secret-vault-master-v1', 'utf8');

export type SecretVaultKeySource = 'secrets_env' | 'storage_env' | 'ephemeral';

export interface SecretVaultStatus {
  keyPersistent: boolean;
  keySource: SecretVaultKeySource;
  keyFingerprint: string;
}

export type AppSecretEnvKey =
  | 'OPENAI_API_KEY'
  | 'OLLAMA_API_KEY'
  | 'SSO_CLIENT_SECRET'
  | 'CALDAV_PASSWORD'
  | 'IMAP_PASSWORD'
  | 'STORAGE_S3_SECRET_KEY'
  | 'STORAGE_WEBDAV_PASSWORD';

export const APP_SECRET_DB_KEYS: Record<AppSecretEnvKey, string> = {
  OPENAI_API_KEY: 'secret:openai_api_key',
  OLLAMA_API_KEY: 'secret:ollama_api_key',
  SSO_CLIENT_SECRET: 'secret:sso_client_secret',
  CALDAV_PASSWORD: 'secret:caldav_password',
  IMAP_PASSWORD: 'secret:imap_password',
  STORAGE_S3_SECRET_KEY: 'secret:storage_s3_secret_key',
  STORAGE_WEBDAV_PASSWORD: 'secret:storage_webdav_password',
};

export interface ResolvedSecretState {
  value: string;
  isSet: boolean;
  source: 'env' | 'db' | 'unset';
  fromEnv: boolean;
  storedInDb: boolean;
  decryptionUnavailable: boolean;
}

let ephemeralMasterKey: Buffer | null = null;
let cachedKeyMaterialRaw: string | null = null;
let cachedKeyMaterialDerived: Buffer | null = null;

function deriveMasterKeyBytes(raw: string): Buffer {
  const trimmed = raw.trim();
  if (cachedKeyMaterialRaw === trimmed && cachedKeyMaterialDerived) {
    return cachedKeyMaterialDerived;
  }

  let key32: Buffer;
  // 1. Exact 64-char hex = 32 bytes (256-bit)
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    key32 = Buffer.from(trimmed, 'hex');
  } else {
    // 2. Base64-encoded 32 bytes (with optional "base64:" prefix)
    const b64Candidate = trimmed.startsWith('base64:') ? trimmed.slice(7).trim() : trimmed;
    let fromB64: Buffer | null = null;
    if (/^[A-Za-z0-9+/]{43}=?$/.test(b64Candidate) || /^[A-Za-z0-9+/]{44}$/.test(b64Candidate)) {
      const decoded = Buffer.from(b64Candidate, 'base64');
      if (decoded.length === 32) {
        fromB64 = decoded;
      }
    }
    if (fromB64) {
      key32 = fromB64;
    } else {
      // 3. Deterministic scrypt stretching for passphrases
      key32 = crypto.scryptSync(trimmed, SCRYPT_MASTER_SALT, 32, { N: 16384, r: 8, p: 1 });
    }
  }

  cachedKeyMaterialRaw = trimmed;
  cachedKeyMaterialDerived = key32;
  return key32;
}

function resolveVaultMasterKey(): {
  key: Buffer;
  source: SecretVaultKeySource;
  persistent: boolean;
} {
  const secretsEnv = (process.env.SECRETS_ENCRYPTION_KEY || '').trim();
  if (secretsEnv.length > 0) {
    return {
      key: deriveMasterKeyBytes(secretsEnv),
      source: 'secrets_env',
      persistent: true,
    };
  }

  const storageEnv = (process.env.STORAGE_ENCRYPTION_KEY || '').trim();
  if (storageEnv.length > 0) {
    return {
      key: deriveMasterKeyBytes(storageEnv),
      source: 'storage_env',
      persistent: true,
    };
  }

  if (!ephemeralMasterKey) {
    ephemeralMasterKey = crypto.randomBytes(32);
  }
  return {
    key: ephemeralMasterKey,
    source: 'ephemeral',
    persistent: false,
  };
}

export function getSecretVaultStatus(): SecretVaultStatus {
  const resolved = resolveVaultMasterKey();
  const keyFingerprint = crypto
    .createHash('sha256')
    .update(resolved.key)
    .digest('hex')
    .slice(0, 12)
    .toUpperCase();
  return {
    keyPersistent: resolved.persistent,
    keySource: resolved.source,
    keyFingerprint,
  };
}

function deriveScopedSubKey(masterKey: Buffer, scope: string, salt: Buffer): Buffer {
  const info = Buffer.from(`archivium-secret-vault-v1:${scope}`, 'utf8');
  return Buffer.from(crypto.hkdfSync('sha256', masterKey, salt, info, 32));
}

export function isEncryptedSecretEnvelope(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith(ENVELOPE_PREFIX) && value.length > ENVELOPE_PREFIX.length + 20;
}

/**
 * Encrypts a secret using AES-256-GCM with per-record random salt, HKDF-SHA256 subkey,
 * random 96-bit IV, and authenticated additional data (AAD) strictly bound to `scope`.
 */
export function encryptSecret(scope: string, plaintext: string): string {
  const cleanScope = scope.trim();
  if (!cleanScope) {
    throw new Error('Verschlüsselungs-Kontext darf nicht leer sein.');
  }
  const { key: masterKey } = resolveVaultMasterKey();
  const salt = crypto.randomBytes(SALT_LEN);
  const iv = crypto.randomBytes(IV_LEN);
  const subKey = deriveScopedSubKey(masterKey, cleanScope, salt);

  const cipher = crypto.createCipheriv('aes-256-gcm', subKey, iv);
  cipher.setAAD(Buffer.from(`archivium-secret:${cleanScope}`, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const payload = Buffer.concat([salt, iv, authTag, ciphertext]).toString('base64url');
  return `${ENVELOPE_PREFIX}${payload}`;
}

/**
 * Decrypts an `ARCS1$` AES-256-GCM secret envelope for the exact `scope`.
 * Returns `null` if empty, malformed, tampered, or encrypted with a different master key.
 */
export function decryptSecret(scope: string, encoded: string | null | undefined): string | null {
  if (!isEncryptedSecretEnvelope(encoded)) {
    return null;
  }
  const cleanScope = scope.trim();
  if (!cleanScope) return null;

  try {
    const raw = Buffer.from(encoded!.slice(ENVELOPE_PREFIX.length), 'base64url');
    if (raw.length < SALT_LEN + IV_LEN + TAG_LEN + 1) {
      return null;
    }

    const salt = raw.subarray(0, SALT_LEN);
    const iv = raw.subarray(SALT_LEN, SALT_LEN + IV_LEN);
    const authTag = raw.subarray(SALT_LEN + IV_LEN, SALT_LEN + IV_LEN + TAG_LEN);
    const ciphertext = raw.subarray(SALT_LEN + IV_LEN + TAG_LEN);

    const { key: masterKey } = resolveVaultMasterKey();
    const subKey = deriveScopedSubKey(masterKey, cleanScope, salt);

    const decipher = crypto.createDecipheriv('aes-256-gcm', subKey, iv);
    decipher.setAAD(Buffer.from(`archivium-secret:${cleanScope}`, 'utf8'));
    decipher.setAuthTag(authTag);

    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    return plain;
  } catch {
    return null;
  }
}

export function inspectRowEncryptedSecret(
  scope: string,
  encoded: string | null | undefined
): {
  value: string | null;
  storedInDb: boolean;
  decryptionUnavailable: boolean;
} {
  const hasStored = Boolean(encoded && encoded.trim().length > 0);
  if (!hasStored) {
    return { value: null, storedInDb: false, decryptionUnavailable: false };
  }
  const decrypted = decryptSecret(scope, encoded);
  if (decrypted === null) {
    return { value: null, storedInDb: true, decryptionUnavailable: true };
  }
  return { value: decrypted, storedInDb: true, decryptionUnavailable: false };
}

/**
 * Resolves an application-level secret from server ENV first, then from encrypted `app_settings`.
 * ENV variables always take precedence over DB-stored encrypted secrets.
 */
export function resolveAppSecretFromSettings(
  envKey: AppSecretEnvKey,
  settings: Record<string, string>
): ResolvedSecretState {
  const envVal = (process.env[envKey] || '').trim();
  if (envVal.length > 0) {
    return {
      value: envVal,
      isSet: true,
      source: 'env',
      fromEnv: true,
      storedInDb: Boolean((settings[APP_SECRET_DB_KEYS[envKey]] || '').trim()),
      decryptionUnavailable: false,
    };
  }

  const dbKey = APP_SECRET_DB_KEYS[envKey];
  const rawEnc = (settings[dbKey] || '').trim();
  if (!rawEnc) {
    return {
      value: '',
      isSet: false,
      source: 'unset',
      fromEnv: false,
      storedInDb: false,
      decryptionUnavailable: false,
    };
  }

  const decrypted = decryptSecret(`app:${dbKey}`, rawEnc);
  if (decrypted && decrypted.length > 0) {
    return {
      value: decrypted,
      isSet: true,
      source: 'db',
      fromEnv: false,
      storedInDb: true,
      decryptionUnavailable: false,
    };
  }

  return {
    value: '',
    isSet: false,
    source: 'unset',
    fromEnv: false,
    storedInDb: true,
    decryptionUnavailable: true,
  };
}

export async function getDbEncryptedAppSecret(
  db: DbAdapter,
  envKey: AppSecretEnvKey
): Promise<ResolvedSecretState> {
  const dbKey = APP_SECRET_DB_KEYS[envKey];
  const row = await db.get<{ value: string }>(
    'SELECT value FROM app_settings WHERE key = ?',
    [dbKey]
  );
  const settings: Record<string, string> = {};
  if (row?.value) {
    settings[dbKey] = row.value;
  }
  return resolveAppSecretFromSettings(envKey, settings);
}

/**
 * Encrypts and persists an application-level secret in `app_settings` under `secret:*`.
 * Passing `null` or an empty string deletes the DB-stored encrypted secret.
 */
export async function setDbEncryptedAppSecret(
  db: DbAdapter,
  envKey: AppSecretEnvKey,
  plaintext: string | null
): Promise<void> {
  const dbKey = APP_SECRET_DB_KEYS[envKey];
  if (plaintext === null || plaintext.length === 0) {
    await db.run('DELETE FROM app_settings WHERE key = ?', [dbKey]);
    return;
  }

  const encrypted = encryptSecret(`app:${dbKey}`, plaintext);
  const existing = await db.get<{ key: string }>(
    'SELECT key FROM app_settings WHERE key = ?',
    [dbKey]
  );
  if (existing) {
    await db.run('UPDATE app_settings SET value = ? WHERE key = ?', [encrypted, dbKey]);
  } else {
    await db.run('INSERT INTO app_settings (key, value) VALUES (?, ?)', [dbKey, encrypted]);
  }
}
