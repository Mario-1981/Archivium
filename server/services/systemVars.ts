import type { DbAdapter, DbDriver } from '../db/adapter.ts';
import {
  getDatabasePublicStatus,
  getDbEnvLocks,
  isEnvVarSet,
  loadPersistedDbConfig,
  resolveSafeSqlitePath,
  savePersistedDbConfig,
  setRuntimeMariaDbPassword,
  switchActiveDatabase,
  validateMariaDbConfig,
} from '../db/adapter.ts';
import { assertSafeExternalUrl } from './security.ts';
import {
  resolveAppSecretFromSettings,
  setDbEncryptedAppSecret,
  type AppSecretEnvKey,
} from './secretVault.ts';
import {
  getStorageEnvLocks,
  getStoragePublicStatus,
  hydrateStorageSecretsFromDb,
  saveStorageSecretsToDb,
} from './storage.ts';

export type SystemVarCategory = 'app' | 'database' | 'ai_ocr' | 'secrets';
export type SystemVarInputType =
  | 'text'
  | 'url'
  | 'number'
  | 'boolean'
  | 'select'
  | 'runtime_secret'
  | 'encrypted_db_secret'
  | 'server_secret_only';

export type SystemVarSource = 'env' | 'system' | 'default' | 'unset';

export interface SystemVariableEntry {
  key: string;
  label: string;
  description: string;
  category: SystemVarCategory;
  inputType: SystemVarInputType;
  options?: string[];
  /** Effective value (empty string for secrets — secrets are NEVER returned to the browser) */
  value: string;
  /** True for secret fields when a value is configured (via ENV or runtime RAM) */
  isSet: boolean;
  source: SystemVarSource;
  lockedByEnv: boolean;
  readOnly: boolean;
  readOnlyReason: string | null;
  defaultValue: string;
  placeholder?: string;
}

export type AppSettingEnvKey =
  | 'APP_URL'
  | 'OPENAI_API_BASE_URL'
  | 'OPENAI_LLM_MODEL'
  | 'OPENAI_EMBEDDING_MODEL'
  | 'OPENAI_CONTEXT_MAX_TOKENS'
  | 'OPENAI_MAX_OUTPUT_TOKENS'
  | 'OPENAI_EMBEDDING_MAX_TOKENS'
  | 'OLLAMA_API_BASE_URL'
  | 'OLLAMA_LLM_MODEL'
  | 'OLLAMA_EMBEDDING_MODEL'
  | 'OLLAMA_CONTEXT_MAX_TOKENS'
  | 'OLLAMA_MAX_OUTPUT_TOKENS'
  | 'OLLAMA_EMBEDDING_MAX_TOKENS'
  | 'AI_PREFER_LLM_PROVIDER'
  | 'AI_PREFER_EMBEDDING_PROVIDER'
  | 'AI_FALLBACK_ON_ERROR'
  | 'AI_CONTEXT_MAX_TOKENS'
  | 'AI_MAX_OUTPUT_TOKENS'
  | 'AI_EMBEDDING_MAX_TOKENS'
  | 'AI_TRUNCATE_STRATEGY'
  | 'OCR_LANGUAGE'
  | 'EMAIL_LEDGER_RETENTION_DAYS'
  | 'TRASH_RETENTION_DAYS'
  | 'MAX_UPLOAD_MB'
  | 'AUTH_LOCAL_LOGIN_ENABLED';

export const DEFAULT_MAX_UPLOAD_MB = 25;
export const MIN_MAX_UPLOAD_MB = 1;
export const MAX_MAX_UPLOAD_MB = 500;

export function parseMaxUploadMb(raw?: string | number | null): number {
  if (raw === null || raw === undefined) return DEFAULT_MAX_UPLOAD_MB;
  const trimmed = String(raw).trim();
  if (!trimmed) return DEFAULT_MAX_UPLOAD_MB;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed)) return DEFAULT_MAX_UPLOAD_MB;
  if (parsed < MIN_MAX_UPLOAD_MB) return MIN_MAX_UPLOAD_MB;
  if (parsed > MAX_MAX_UPLOAD_MB) return MAX_MAX_UPLOAD_MB;
  return parsed;
}

export async function getEffectiveMaxUploadMb(db: DbAdapter): Promise<number> {
  if (isEnvVarSet('MAX_UPLOAD_MB')) {
    return parseMaxUploadMb(process.env.MAX_UPLOAD_MB);
  }
  const row = await db.get<{ value: string }>('SELECT value FROM app_settings WHERE key = ?', [
    'max_upload_mb',
  ]);
  return parseMaxUploadMb(row?.value);
}

export async function getEffectiveMaxUploadBytes(db: DbAdapter): Promise<number> {
  return (await getEffectiveMaxUploadMb(db)) * 1024 * 1024;
}

const APP_SETTING_KEY_MAP: Record<
  AppSettingEnvKey,
  { dbKey: string; defaultValue: string; allowEmptyOverride?: boolean }
> = {
  APP_URL: { dbKey: 'app_url', defaultValue: '' },
  OPENAI_API_BASE_URL: { dbKey: 'openai_api_base_url', defaultValue: '' },
  OPENAI_LLM_MODEL: { dbKey: 'openai_llm_model', defaultValue: 'gpt-4o-mini', allowEmptyOverride: true },
  OPENAI_EMBEDDING_MODEL: {
    dbKey: 'openai_embedding_model',
    defaultValue: 'text-embedding-3-small',
    allowEmptyOverride: true,
  },
  OPENAI_CONTEXT_MAX_TOKENS: { dbKey: 'openai_context_max_tokens', defaultValue: '32768' },
  OPENAI_MAX_OUTPUT_TOKENS: { dbKey: 'openai_max_output_tokens', defaultValue: '4096' },
  OPENAI_EMBEDDING_MAX_TOKENS: { dbKey: 'openai_embedding_max_tokens', defaultValue: '8192' },
  OLLAMA_API_BASE_URL: { dbKey: 'ollama_api_base_url', defaultValue: '' },
  OLLAMA_LLM_MODEL: { dbKey: 'ollama_llm_model', defaultValue: 'llama3.2', allowEmptyOverride: true },
  OLLAMA_EMBEDDING_MODEL: {
    dbKey: 'ollama_embedding_model',
    defaultValue: 'nomic-embed-text',
    allowEmptyOverride: true,
  },
  OLLAMA_CONTEXT_MAX_TOKENS: { dbKey: 'ollama_context_max_tokens', defaultValue: '8192' },
  OLLAMA_MAX_OUTPUT_TOKENS: { dbKey: 'ollama_max_output_tokens', defaultValue: '2048' },
  OLLAMA_EMBEDDING_MAX_TOKENS: { dbKey: 'ollama_embedding_max_tokens', defaultValue: '2048' },
  AI_PREFER_LLM_PROVIDER: { dbKey: 'ai_prefer_llm_provider', defaultValue: 'auto' },
  AI_PREFER_EMBEDDING_PROVIDER: { dbKey: 'ai_prefer_embedding_provider', defaultValue: 'auto' },
  AI_FALLBACK_ON_ERROR: { dbKey: 'ai_fallback_on_error', defaultValue: 'false' },
  AI_CONTEXT_MAX_TOKENS: { dbKey: 'ai_context_max_tokens', defaultValue: '8192' },
  AI_MAX_OUTPUT_TOKENS: { dbKey: 'ai_max_output_tokens', defaultValue: '2048' },
  AI_EMBEDDING_MAX_TOKENS: { dbKey: 'ai_embedding_max_tokens', defaultValue: '2048' },
  AI_TRUNCATE_STRATEGY: { dbKey: 'ai_truncate_strategy', defaultValue: 'head_tail' },
  OCR_LANGUAGE: { dbKey: 'ocr_language', defaultValue: 'deu+eng' },
  EMAIL_LEDGER_RETENTION_DAYS: { dbKey: 'email_ledger_retention_days', defaultValue: '0' },
  TRASH_RETENTION_DAYS: { dbKey: 'trash_retention_days', defaultValue: '30' },
  MAX_UPLOAD_MB: { dbKey: 'max_upload_mb', defaultValue: String(DEFAULT_MAX_UPLOAD_MB) },
  AUTH_LOCAL_LOGIN_ENABLED: { dbKey: 'auth_local_login_enabled', defaultValue: 'true' },
};

const SERVER_SECRET_ONLY_KEYS = new Set([
  'ADMIN_INITIAL_PASSWORD',
  'SECRETS_ENCRYPTION_KEY',
  'STORAGE_ENCRYPTION_KEY',
  'PDF_PASSWORD_ENCRYPTION_KEY',
]);

const ENCRYPTED_DB_SECRET_KEYS: ReadonlyArray<AppSecretEnvKey> = [
  'OPENAI_API_KEY',
  'OLLAMA_API_KEY',
  'SSO_CLIENT_SECRET',
  'CALDAV_PASSWORD',
  'IMAP_PASSWORD',
  'STORAGE_S3_SECRET_KEY',
  'STORAGE_WEBDAV_PASSWORD',
];
const ENCRYPTED_DB_SECRET_SET = new Set<string>(ENCRYPTED_DB_SECRET_KEYS);

export function resolveEffectiveAppSetting(
  envKey: AppSettingEnvKey,
  settings: Record<string, string>
): { value: string; source: SystemVarSource; lockedByEnv: boolean } {
  const meta = APP_SETTING_KEY_MAP[envKey];
  if (isEnvVarSet(envKey)) {
    return {
      value: process.env[envKey]!.trim(),
      source: 'env',
      lockedByEnv: true,
    };
  }
  const hasExplicitDbEntry = Object.prototype.hasOwnProperty.call(settings, meta.dbKey);
  const dbVal = (settings[meta.dbKey] || '').trim();
  if (dbVal.length > 0) {
    return {
      value: dbVal,
      source: 'system',
      lockedByEnv: false,
    };
  }
  if (meta.allowEmptyOverride && hasExplicitDbEntry) {
    return {
      value: '',
      source: 'unset',
      lockedByEnv: false,
    };
  }
  return {
    value: meta.defaultValue,
    source: meta.defaultValue ? 'default' : 'unset',
    lockedByEnv: false,
  };
}

export interface LocalLoginPolicy {
  enabled: boolean;
  dbEnabled: boolean;
  lockedByEnv: boolean;
  source: SystemVarSource;
  emergencyEnvOverride: boolean;
}

export function parseLocalLoginEnabledFlag(
  raw: string | boolean | number | null | undefined,
  fallback = true
): boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw !== 0;
  const normalized = String(raw ?? '').trim().toLowerCase();
  if (!normalized) return fallback;
  if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === 'off') {
    return false;
  }
  if (normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on') {
    return true;
  }
  return fallback;
}

export function resolveLocalLoginPolicyFromSettings(
  settings: Record<string, string>
): LocalLoginPolicy {
  const hasDbEntry =
    Object.prototype.hasOwnProperty.call(settings, 'auth_local_login_enabled') &&
    (settings.auth_local_login_enabled || '').trim().length > 0;
  const dbEnabled = parseLocalLoginEnabledFlag(settings.auth_local_login_enabled, true);

  if (isEnvVarSet('AUTH_LOCAL_LOGIN_ENABLED')) {
    const enabled = parseLocalLoginEnabledFlag(process.env.AUTH_LOCAL_LOGIN_ENABLED, true);
    return {
      enabled,
      dbEnabled,
      lockedByEnv: true,
      source: 'env',
      emergencyEnvOverride: enabled && !dbEnabled,
    };
  }

  return {
    enabled: dbEnabled,
    dbEnabled,
    lockedByEnv: false,
    source: hasDbEntry ? 'system' : 'default',
    emergencyEnvOverride: false,
  };
}

export async function getLocalLoginPolicy(db: DbAdapter): Promise<LocalLoginPolicy> {
  const row = await db.get<{ value: string }>(
    'SELECT value FROM app_settings WHERE key = ?',
    ['auth_local_login_enabled']
  );
  const settings: Record<string, string> = {};
  if (row?.value !== undefined) {
    settings.auth_local_login_enabled = row.value;
  }
  return resolveLocalLoginPolicyFromSettings(settings);
}

export function getAllEnvLocks(): Record<string, boolean> {
  const dbLocks = getDbEnvLocks();
  const storageLocks = getStorageEnvLocks();
  return {
    APP_URL: isEnvVarSet('APP_URL'),
    AUTH_LOCAL_LOGIN_ENABLED: isEnvVarSet('AUTH_LOCAL_LOGIN_ENABLED'),
    TZ: isEnvVarSet('TZ'),
    PUID: isEnvVarSet('PUID'),
    PGID: isEnvVarSet('PGID'),
    ...dbLocks,
    ...storageLocks,
    OPENAI_API_BASE_URL: isEnvVarSet('OPENAI_API_BASE_URL'),
    OPENAI_LLM_MODEL: isEnvVarSet('OPENAI_LLM_MODEL'),
    OPENAI_EMBEDDING_MODEL: isEnvVarSet('OPENAI_EMBEDDING_MODEL'),
    OPENAI_CONTEXT_MAX_TOKENS: isEnvVarSet('OPENAI_CONTEXT_MAX_TOKENS'),
    OPENAI_MAX_OUTPUT_TOKENS: isEnvVarSet('OPENAI_MAX_OUTPUT_TOKENS'),
    OPENAI_EMBEDDING_MAX_TOKENS: isEnvVarSet('OPENAI_EMBEDDING_MAX_TOKENS'),
    OLLAMA_API_BASE_URL: isEnvVarSet('OLLAMA_API_BASE_URL'),
    OLLAMA_LLM_MODEL: isEnvVarSet('OLLAMA_LLM_MODEL'),
    OLLAMA_EMBEDDING_MODEL: isEnvVarSet('OLLAMA_EMBEDDING_MODEL'),
    OLLAMA_CONTEXT_MAX_TOKENS: isEnvVarSet('OLLAMA_CONTEXT_MAX_TOKENS'),
    OLLAMA_MAX_OUTPUT_TOKENS: isEnvVarSet('OLLAMA_MAX_OUTPUT_TOKENS'),
    OLLAMA_EMBEDDING_MAX_TOKENS: isEnvVarSet('OLLAMA_EMBEDDING_MAX_TOKENS'),
    AI_PREFER_LLM_PROVIDER: isEnvVarSet('AI_PREFER_LLM_PROVIDER'),
    AI_PREFER_EMBEDDING_PROVIDER: isEnvVarSet('AI_PREFER_EMBEDDING_PROVIDER'),
    AI_FALLBACK_ON_ERROR: isEnvVarSet('AI_FALLBACK_ON_ERROR'),
    AI_CONTEXT_MAX_TOKENS: isEnvVarSet('AI_CONTEXT_MAX_TOKENS'),
    AI_MAX_OUTPUT_TOKENS: isEnvVarSet('AI_MAX_OUTPUT_TOKENS'),
    AI_EMBEDDING_MAX_TOKENS: isEnvVarSet('AI_EMBEDDING_MAX_TOKENS'),
    AI_TRUNCATE_STRATEGY: isEnvVarSet('AI_TRUNCATE_STRATEGY'),
    OCR_LANGUAGE: isEnvVarSet('OCR_LANGUAGE'),
    EMAIL_LEDGER_RETENTION_DAYS: isEnvVarSet('EMAIL_LEDGER_RETENTION_DAYS'),
    TRASH_RETENTION_DAYS: isEnvVarSet('TRASH_RETENTION_DAYS'),
    MAX_UPLOAD_MB: isEnvVarSet('MAX_UPLOAD_MB'),
    OPENAI_API_KEY: isEnvVarSet('OPENAI_API_KEY'),
    OLLAMA_API_KEY: isEnvVarSet('OLLAMA_API_KEY'),
    SSO_CLIENT_SECRET: isEnvVarSet('SSO_CLIENT_SECRET'),
    CALDAV_PASSWORD: isEnvVarSet('CALDAV_PASSWORD'),
    IMAP_PASSWORD: isEnvVarSet('IMAP_PASSWORD'),
    ADMIN_INITIAL_PASSWORD: isEnvVarSet('ADMIN_INITIAL_PASSWORD'),
    SECRETS_ENCRYPTION_KEY: isEnvVarSet('SECRETS_ENCRYPTION_KEY'),
    PDF_PASSWORD_ENCRYPTION_KEY: isEnvVarSet('PDF_PASSWORD_ENCRYPTION_KEY'),
  };
}

async function getSettingMapRaw(db: DbAdapter): Promise<Record<string, string>> {
  const rows = await db.query<{ key: string; value: string }>('SELECT key, value FROM app_settings');
  const map: Record<string, string> = {};
  for (const r of rows) {
    map[r.key] = r.value;
  }
  return map;
}

async function upsertAppSetting(db: DbAdapter, key: string, value: string): Promise<void> {
  const existing = await db.get<{ key: string }>('SELECT key FROM app_settings WHERE key = ?', [key]);
  if (existing) {
    await db.run('UPDATE app_settings SET value = ? WHERE key = ?', [value, key]);
  } else {
    await db.run('INSERT INTO app_settings (key, value) VALUES (?, ?)', [key, value]);
  }
}

export async function getSystemVariablesSnapshot(db: DbAdapter): Promise<SystemVariableEntry[]> {
  const settings = await getSettingMapRaw(db);
  const dbStatus = getDatabasePublicStatus();
  const dbLocks = dbStatus.envLocks;
  const storageStatus = getStoragePublicStatus();

  const appUrl = resolveEffectiveAppSetting('APP_URL', settings);
  const openaiBase = resolveEffectiveAppSetting('OPENAI_API_BASE_URL', settings);
  const openaiLlm = resolveEffectiveAppSetting('OPENAI_LLM_MODEL', settings);
  const openaiEmbed = resolveEffectiveAppSetting('OPENAI_EMBEDDING_MODEL', settings);
  const openaiContextMax = resolveEffectiveAppSetting('OPENAI_CONTEXT_MAX_TOKENS', settings);
  const openaiMaxOutput = resolveEffectiveAppSetting('OPENAI_MAX_OUTPUT_TOKENS', settings);
  const openaiEmbedMax = resolveEffectiveAppSetting('OPENAI_EMBEDDING_MAX_TOKENS', settings);
  const ollamaBase = resolveEffectiveAppSetting('OLLAMA_API_BASE_URL', settings);
  const ollamaLlm = resolveEffectiveAppSetting('OLLAMA_LLM_MODEL', settings);
  const ollamaEmbed = resolveEffectiveAppSetting('OLLAMA_EMBEDDING_MODEL', settings);
  const ollamaContextMax = resolveEffectiveAppSetting('OLLAMA_CONTEXT_MAX_TOKENS', settings);
  const ollamaMaxOutput = resolveEffectiveAppSetting('OLLAMA_MAX_OUTPUT_TOKENS', settings);
  const ollamaEmbedMax = resolveEffectiveAppSetting('OLLAMA_EMBEDDING_MAX_TOKENS', settings);
  const aiPreferLlm = resolveEffectiveAppSetting('AI_PREFER_LLM_PROVIDER', settings);
  const aiPreferEmbedding = resolveEffectiveAppSetting('AI_PREFER_EMBEDDING_PROVIDER', settings);
  const aiFallbackOnError = resolveEffectiveAppSetting('AI_FALLBACK_ON_ERROR', settings);
  const aiTruncateStrategy = resolveEffectiveAppSetting('AI_TRUNCATE_STRATEGY', settings);
  const ocrLang = resolveEffectiveAppSetting('OCR_LANGUAGE', settings);
  const emailLedgerRetention = resolveEffectiveAppSetting('EMAIL_LEDGER_RETENTION_DAYS', settings);
  const trashRetention = resolveEffectiveAppSetting('TRASH_RETENTION_DAYS', settings);
  const maxUploadMb = resolveEffectiveAppSetting('MAX_UPLOAD_MB', settings);

  const envLockReason = 'Über Server-Umgebungsvariable (ENV) vorgegeben — schreibgeschützt.';
  const secretOnlyReason =
    'Master-Schlüssel und Boot-Secrets werden aus Sicherheitsgründen ausschließlich über Server-Umgebungsvariablen (.env / Docker) verwaltet und niemals in der Datenbank gespeichert.';

  const openAiKeyState = resolveAppSecretFromSettings('OPENAI_API_KEY', settings);
  const ollamaKeyState = resolveAppSecretFromSettings('OLLAMA_API_KEY', settings);
  const ssoSecretState = resolveAppSecretFromSettings('SSO_CLIENT_SECRET', settings);
  const caldavSecretState = resolveAppSecretFromSettings('CALDAV_PASSWORD', settings);
  const imapSecretState = resolveAppSecretFromSettings('IMAP_PASSWORD', settings);
  const s3SecretState = resolveAppSecretFromSettings('STORAGE_S3_SECRET_KEY', settings);
  const webdavSecretState = resolveAppSecretFromSettings('STORAGE_WEBDAV_PASSWORD', settings);

  const localLoginPolicy = resolveLocalLoginPolicyFromSettings(settings);

  const entries: SystemVariableEntry[] = [
    // --- Anwendung ---
    {
      key: 'APP_URL',
      label: 'Öffentliche Anwendungs-URL',
      description: 'Basis-URL dieser Archivium-Instanz für OIDC-/SSO-Callbacks und Weiterleitungen.',
      category: 'app',
      inputType: 'url',
      value: appUrl.value,
      isSet: Boolean(appUrl.value),
      source: appUrl.source,
      lockedByEnv: appUrl.lockedByEnv,
      readOnly: appUrl.lockedByEnv,
      readOnlyReason: appUrl.lockedByEnv ? envLockReason : null,
      defaultValue: '',
      placeholder: 'https://archiv.firma.de',
    },
    {
      key: 'MAX_UPLOAD_MB',
      label: 'Maximale Upload-Dateigröße (MB)',
      description:
        'Maximale Dateigröße pro Dokument für Web-Upload, Kamera-Scan, HTTPS-Ingest-API, lokalen Ordner-Import und E-Mail-Anhänge (Standard: 25 MB, Bereich: 1–500 MB). Hinweis: Bei Betrieb hinter einem Reverse-Proxy (z. B. Nginx) dort ggf. ebenfalls client_max_body_size erhöhen.',
      category: 'app',
      inputType: 'number',
      value: String(parseMaxUploadMb(maxUploadMb.value)),
      isSet: true,
      source: maxUploadMb.source,
      lockedByEnv: maxUploadMb.lockedByEnv,
      readOnly: maxUploadMb.lockedByEnv,
      readOnlyReason: maxUploadMb.lockedByEnv ? envLockReason : null,
      defaultValue: String(DEFAULT_MAX_UPLOAD_MB),
      placeholder: '25',
    },
    {
      key: 'AUTH_LOCAL_LOGIN_ENABLED',
      label: 'Lokaler Login (Passwort & Passkeys)',
      description:
        'Erlaubt die lokale Anmeldung per Benutzername/Passwort und Passkey. Kann bei aktivem SSO ausgeschaltet werden. Im Notfall über Server-ENV AUTH_LOCAL_LOGIN_ENABLED=true jederzeit wieder aktivierbar (ENV hat stets Vorrang vor der Datenbank).',
      category: 'app',
      inputType: 'boolean',
      value: localLoginPolicy.enabled ? 'true' : 'false',
      isSet: true,
      source: localLoginPolicy.source,
      lockedByEnv: localLoginPolicy.lockedByEnv,
      readOnly: localLoginPolicy.lockedByEnv,
      readOnlyReason: localLoginPolicy.lockedByEnv
        ? localLoginPolicy.emergencyEnvOverride
          ? 'Notfall-Override über Server-ENV (AUTH_LOCAL_LOGIN_ENABLED=true) aktiv — schreibgeschützt.'
          : envLockReason
        : null,
      defaultValue: 'true',
    },
    {
      key: 'TZ',
      label: 'Zeitzone (Container / Server)',
      description:
        'IANA-Zeitzone für Zeitstempel, Kalender, Logs und geplante Aufgaben (z. B. Europe/Berlin). Wird über die Server-/Docker-Umgebung gesetzt.',
      category: 'app',
      inputType: 'text',
      value: isEnvVarSet('TZ')
        ? process.env.TZ!.trim()
        : Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Berlin',
      isSet: true,
      source: isEnvVarSet('TZ') ? 'env' : 'default',
      lockedByEnv: isEnvVarSet('TZ'),
      readOnly: true,
      readOnlyReason:
        'Wird beim Container-/Serverstart über die Umgebungsvariable TZ vorgegeben (schreibgeschützt).',
      defaultValue: 'Europe/Berlin',
      placeholder: 'Europe/Berlin',
    },
    {
      key: 'PUID',
      label: 'Benutzer-ID (PUID)',
      description:
        'Numerische Linux-Benutzer-ID für den Docker-Prozess und Dateiberechtigungen auf /app/data (Standard: 1000).',
      category: 'app',
      inputType: 'number',
      value: isEnvVarSet('PUID')
        ? process.env.PUID!.trim()
        : String(typeof process.getuid === 'function' ? process.getuid() : 1000),
      isSet: true,
      source: isEnvVarSet('PUID') ? 'env' : 'default',
      lockedByEnv: isEnvVarSet('PUID'),
      readOnly: true,
      readOnlyReason:
        'Wird beim Docker-Containerstart über die Umgebungsvariable PUID angewendet (schreibgeschützt).',
      defaultValue: '1000',
      placeholder: '1000',
    },
    {
      key: 'PGID',
      label: 'Gruppen-ID (PGID)',
      description:
        'Numerische Linux-Gruppen-ID für den Docker-Prozess und Dateiberechtigungen auf /app/data (Standard: 1000).',
      category: 'app',
      inputType: 'number',
      value: isEnvVarSet('PGID')
        ? process.env.PGID!.trim()
        : String(typeof process.getgid === 'function' ? process.getgid() : 1000),
      isSet: true,
      source: isEnvVarSet('PGID') ? 'env' : 'default',
      lockedByEnv: isEnvVarSet('PGID'),
      readOnly: true,
      readOnlyReason:
        'Wird beim Docker-Containerstart über die Umgebungsvariable PGID angewendet (schreibgeschützt).',
      defaultValue: '1000',
      placeholder: '1000',
    },

    // --- Datenbank ---
    {
      key: 'DB_DRIVER',
      label: 'Aktiver Datenbank-Treiber',
      description: 'Bestimmt, ob Archivium mit lokalem SQLite oder einem MariaDB-Server arbeitet.',
      category: 'database',
      inputType: 'select',
      options: ['sqlite', 'mariadb'],
      value: dbStatus.activeDriver,
      isSet: true,
      source: dbLocks.DB_DRIVER ? 'env' : 'system',
      lockedByEnv: dbLocks.DB_DRIVER,
      readOnly: dbLocks.DB_DRIVER,
      readOnlyReason: dbLocks.DB_DRIVER ? envLockReason : null,
      defaultValue: 'sqlite',
    },
    {
      key: 'SQLITE_PATH',
      label: 'SQLite-Dateiname',
      description: 'Dateiname der lokalen SQLite-Datenbank innerhalb von ./data/ (z. B. archivium.db).',
      category: 'database',
      inputType: 'text',
      value: dbStatus.sqliteFilename,
      isSet: Boolean(dbStatus.sqliteFilename),
      source: dbLocks.SQLITE_PATH
        ? 'env'
        : dbStatus.sqliteFilename === 'archivium.db'
          ? 'default'
          : 'system',
      lockedByEnv: dbLocks.SQLITE_PATH,
      readOnly: dbLocks.SQLITE_PATH,
      readOnlyReason: dbLocks.SQLITE_PATH ? envLockReason : null,
      defaultValue: 'archivium.db',
      placeholder: 'archivium.db',
    },
    {
      key: 'MARIADB_HOST',
      label: 'MariaDB-Host / IP',
      description: 'Hostname oder IP-Adresse des MariaDB-Datenbankservers.',
      category: 'database',
      inputType: 'text',
      value: dbStatus.mariadb.host,
      isSet: Boolean(dbStatus.mariadb.host),
      source: dbLocks.MARIADB_HOST ? 'env' : dbStatus.mariadb.host ? 'system' : 'unset',
      lockedByEnv: dbLocks.MARIADB_HOST,
      readOnly: dbLocks.MARIADB_HOST,
      readOnlyReason: dbLocks.MARIADB_HOST ? envLockReason : null,
      defaultValue: '',
      placeholder: '127.0.0.1',
    },
    {
      key: 'MARIADB_PORT',
      label: 'MariaDB-Port',
      description: 'TCP-Port des MariaDB-Servers (Standard: 3306).',
      category: 'database',
      inputType: 'number',
      value: String(dbStatus.mariadb.port),
      isSet: true,
      source: dbLocks.MARIADB_PORT
        ? 'env'
        : dbStatus.mariadb.port === 3306
          ? 'default'
          : 'system',
      lockedByEnv: dbLocks.MARIADB_PORT,
      readOnly: dbLocks.MARIADB_PORT,
      readOnlyReason: dbLocks.MARIADB_PORT ? envLockReason : null,
      defaultValue: '3306',
      placeholder: '3306',
    },
    {
      key: 'MARIADB_USER',
      label: 'MariaDB-Benutzername',
      description: 'Datenbankbenutzer für den Zugriff auf MariaDB.',
      category: 'database',
      inputType: 'text',
      value: dbStatus.mariadb.user,
      isSet: Boolean(dbStatus.mariadb.user),
      source: dbLocks.MARIADB_USER ? 'env' : dbStatus.mariadb.user ? 'system' : 'unset',
      lockedByEnv: dbLocks.MARIADB_USER,
      readOnly: dbLocks.MARIADB_USER,
      readOnlyReason: dbLocks.MARIADB_USER ? envLockReason : null,
      defaultValue: '',
      placeholder: 'archivium',
    },
    {
      key: 'MARIADB_DATABASE',
      label: 'MariaDB-Datenbankname',
      description: 'Name des Schemas bzw. der Datenbank auf dem MariaDB-Server.',
      category: 'database',
      inputType: 'text',
      value: dbStatus.mariadb.database,
      isSet: Boolean(dbStatus.mariadb.database),
      source: dbLocks.MARIADB_DATABASE
        ? 'env'
        : dbStatus.mariadb.database === 'archivium'
          ? 'default'
          : 'system',
      lockedByEnv: dbLocks.MARIADB_DATABASE,
      readOnly: dbLocks.MARIADB_DATABASE,
      readOnlyReason: dbLocks.MARIADB_DATABASE ? envLockReason : null,
      defaultValue: 'archivium',
      placeholder: 'archivium',
    },
    {
      key: 'MARIADB_SSL',
      label: 'MariaDB TLS/SSL erzwingen',
      description: 'Aktiviert verschlüsselte TLS-Verbindungen zum MariaDB-Server.',
      category: 'database',
      inputType: 'boolean',
      value: dbStatus.mariadb.ssl ? 'true' : 'false',
      isSet: true,
      source: dbLocks.MARIADB_SSL ? 'env' : dbStatus.mariadb.ssl ? 'system' : 'default',
      lockedByEnv: dbLocks.MARIADB_SSL,
      readOnly: dbLocks.MARIADB_SSL,
      readOnlyReason: dbLocks.MARIADB_SSL ? envLockReason : null,
      defaultValue: 'false',
    },
    {
      key: 'MARIADB_PASSWORD',
      label: 'MariaDB-Passwort (Laufzeit / ENV)',
      description:
        'Wird bei Eingabe über das Webinterface ausschließlich im Arbeitsspeicher gehalten und niemals auf Festplatte gespeichert.',
      category: 'database',
      inputType: 'runtime_secret',
      value: '',
      isSet: dbStatus.mariadbPasswordSet,
      source: dbLocks.MARIADB_PASSWORD
        ? 'env'
        : dbStatus.mariadbPasswordSet
          ? 'system'
          : 'unset',
      lockedByEnv: dbLocks.MARIADB_PASSWORD,
      readOnly: dbLocks.MARIADB_PASSWORD,
      readOnlyReason: dbLocks.MARIADB_PASSWORD ? envLockReason : null,
      defaultValue: '',
      placeholder: dbStatus.mariadbPasswordSet ? '•••••••• (gesetzt)' : 'Passwort für Laufzeit setzen',
    },
    {
      key: 'EMAIL_LEDGER_RETENTION_DAYS',
      label: 'E-Mail-Merkliste Speicherfrist (Tage)',
      description:
        'Wie lange Archivium bereits gelesene E-Mails und Abrufprotokolle speichert, um Doppelimporte zu verhindern (0 = für immer, 365 = 1 Jahr, 730 = 2 Jahre, 7–36500 Tage). Archivierte Dokumente bleiben stets erhalten.',
      category: 'database',
      inputType: 'number',
      value: emailLedgerRetention.value,
      isSet: Boolean(emailLedgerRetention.value),
      source: emailLedgerRetention.source,
      lockedByEnv: emailLedgerRetention.lockedByEnv,
      readOnly: emailLedgerRetention.lockedByEnv,
      readOnlyReason: emailLedgerRetention.lockedByEnv ? envLockReason : null,
      defaultValue: '0',
      placeholder: '0 (für immer)',
    },
    {
      key: 'TRASH_RETENTION_DAYS',
      label: 'Papierkorb-Aufbewahrungsdauer (Tage)',
      description:
        'Wie lange gelöschte Dokumente im Papierkorb verbleiben, bevor sie automatisch endgültig gelöscht werden (0 = niemals automatisch leeren, Standard: 30 Tage, 1–3650 Tage).',
      category: 'database',
      inputType: 'number',
      value: trashRetention.value,
      isSet: Boolean(trashRetention.value),
      source: trashRetention.source,
      lockedByEnv: trashRetention.lockedByEnv,
      readOnly: trashRetention.lockedByEnv,
      readOnlyReason: trashRetention.lockedByEnv ? envLockReason : null,
      defaultValue: '30',
      placeholder: '30',
    },

    // --- KI & OCR ---
    {
      key: 'OPENAI_API_BASE_URL',
      label: 'OpenAI-kompatible Endpunkt-URL',
      description:
        'Basis-URL für OpenAI, LiteLLM, vLLM oder einen erreichbaren OpenAI-kompatiblen API-Server (https://…).',
      category: 'ai_ocr',
      inputType: 'url',
      value: openaiBase.value,
      isSet: Boolean(openaiBase.value),
      source: openaiBase.source,
      lockedByEnv: openaiBase.lockedByEnv,
      readOnly: openaiBase.lockedByEnv,
      readOnlyReason: openaiBase.lockedByEnv ? envLockReason : null,
      defaultValue: '',
      placeholder: 'https://api.openai.com/v1',
    },
    {
      key: 'OPENAI_LLM_MODEL',
      label: 'OpenAI-kompatibles LLM-Modell',
      description: 'Modellname für Kategorisierung, Kalender-Extraktion und KI-Suche.',
      category: 'ai_ocr',
      inputType: 'text',
      value: openaiLlm.value,
      isSet: Boolean(openaiLlm.value),
      source: openaiLlm.source,
      lockedByEnv: openaiLlm.lockedByEnv,
      readOnly: openaiLlm.lockedByEnv,
      readOnlyReason: openaiLlm.lockedByEnv ? envLockReason : null,
      defaultValue: 'gpt-4o-mini',
      placeholder: 'gpt-4o-mini',
    },
    {
      key: 'OPENAI_EMBEDDING_MODEL',
      label: 'OpenAI-kompatibles Embedding-Modell',
      description: 'Modellname für die semantische Vektor-Suche über OpenAI-kompatible APIs.',
      category: 'ai_ocr',
      inputType: 'text',
      value: openaiEmbed.value,
      isSet: Boolean(openaiEmbed.value),
      source: openaiEmbed.source,
      lockedByEnv: openaiEmbed.lockedByEnv,
      readOnly: openaiEmbed.lockedByEnv,
      readOnlyReason: openaiEmbed.lockedByEnv ? envLockReason : null,
      defaultValue: 'text-embedding-3-small',
      placeholder: 'text-embedding-3-small',
    },
    {
      key: 'OLLAMA_API_BASE_URL',
      label: 'Ollama API Endpunkt-URL',
      description:
        'Basis-URL Ihres Ollama-Servers für native /api/chat- und /api/embed-Aufrufe (z. B. https://ollama.firma.de).',
      category: 'ai_ocr',
      inputType: 'url',
      value: ollamaBase.value,
      isSet: Boolean(ollamaBase.value),
      source: ollamaBase.source,
      lockedByEnv: ollamaBase.lockedByEnv,
      readOnly: ollamaBase.lockedByEnv,
      readOnlyReason: ollamaBase.lockedByEnv ? envLockReason : null,
      defaultValue: '',
      placeholder: 'https://ollama.firma.de',
    },
    {
      key: 'OLLAMA_LLM_MODEL',
      label: 'Ollama LLM-Modell',
      description: 'Installiertes Ollama-Modell für Kategorisierung, Kalender & KI-Suche (z. B. llama3.2, qwen2.5, mistral).',
      category: 'ai_ocr',
      inputType: 'text',
      value: ollamaLlm.value,
      isSet: Boolean(ollamaLlm.value),
      source: ollamaLlm.source,
      lockedByEnv: ollamaLlm.lockedByEnv,
      readOnly: ollamaLlm.lockedByEnv,
      readOnlyReason: ollamaLlm.lockedByEnv ? envLockReason : null,
      defaultValue: 'llama3.2',
      placeholder: 'llama3.2',
    },
    {
      key: 'OLLAMA_EMBEDDING_MODEL',
      label: 'Ollama Embedding-Modell',
      description: 'Installiertes Ollama-Embedding-Modell für semantische Vektorsuche (z. B. nomic-embed-text, mxbai-embed-large).',
      category: 'ai_ocr',
      inputType: 'text',
      value: ollamaEmbed.value,
      isSet: Boolean(ollamaEmbed.value),
      source: ollamaEmbed.source,
      lockedByEnv: ollamaEmbed.lockedByEnv,
      readOnly: ollamaEmbed.lockedByEnv,
      readOnlyReason: ollamaEmbed.lockedByEnv ? envLockReason : null,
      defaultValue: 'nomic-embed-text',
      placeholder: 'nomic-embed-text',
    },
    {
      key: 'OPENAI_CONTEXT_MAX_TOKENS',
      label: 'OpenAI-kompatible LLM-Kontextlänge (max. Token)',
      description: 'Maximales Kontextfenster für OpenAI-kompatible LLM-Anfragen (512–262.144 Token).',
      category: 'ai_ocr',
      inputType: 'number',
      value: openaiContextMax.value,
      isSet: Boolean(openaiContextMax.value),
      source: openaiContextMax.source,
      lockedByEnv: openaiContextMax.lockedByEnv,
      readOnly: openaiContextMax.lockedByEnv,
      readOnlyReason: openaiContextMax.lockedByEnv ? envLockReason : null,
      defaultValue: '32768',
      placeholder: '32768',
    },
    {
      key: 'OPENAI_MAX_OUTPUT_TOKENS',
      label: 'OpenAI-kompatible max. Antwortlänge (max_tokens)',
      description: 'Maximale Antwortlänge pro OpenAI-kompatiblem LLM-Aufruf (128–32.768 Token).',
      category: 'ai_ocr',
      inputType: 'number',
      value: openaiMaxOutput.value,
      isSet: Boolean(openaiMaxOutput.value),
      source: openaiMaxOutput.source,
      lockedByEnv: openaiMaxOutput.lockedByEnv,
      readOnly: openaiMaxOutput.lockedByEnv,
      readOnlyReason: openaiMaxOutput.lockedByEnv ? envLockReason : null,
      defaultValue: '4096',
      placeholder: '4096',
    },
    {
      key: 'OPENAI_EMBEDDING_MAX_TOKENS',
      label: 'OpenAI-kompatible Embedding-Kontextlänge (max. Token)',
      description: 'Maximale Eingabelänge für OpenAI-kompatible Vektor-Embeddings (128–32.768 Token).',
      category: 'ai_ocr',
      inputType: 'number',
      value: openaiEmbedMax.value,
      isSet: Boolean(openaiEmbedMax.value),
      source: openaiEmbedMax.source,
      lockedByEnv: openaiEmbedMax.lockedByEnv,
      readOnly: openaiEmbedMax.lockedByEnv,
      readOnlyReason: openaiEmbedMax.lockedByEnv ? envLockReason : null,
      defaultValue: '8192',
      placeholder: '8192',
    },
    {
      key: 'OLLAMA_CONTEXT_MAX_TOKENS',
      label: 'Ollama LLM-Kontextlänge (num_ctx, max. Token)',
      description: 'Maximales Kontextfenster für Ollama-Anfragen (512–262.144 Token; setzt direkt num_ctx).',
      category: 'ai_ocr',
      inputType: 'number',
      value: ollamaContextMax.value,
      isSet: Boolean(ollamaContextMax.value),
      source: ollamaContextMax.source,
      lockedByEnv: ollamaContextMax.lockedByEnv,
      readOnly: ollamaContextMax.lockedByEnv,
      readOnlyReason: ollamaContextMax.lockedByEnv ? envLockReason : null,
      defaultValue: '8192',
      placeholder: '8192',
    },
    {
      key: 'OLLAMA_MAX_OUTPUT_TOKENS',
      label: 'Ollama max. Antwortlänge (num_predict)',
      description: 'Maximale Antwortlänge pro Ollama-Aufruf (128–32.768 Token; setzt num_predict).',
      category: 'ai_ocr',
      inputType: 'number',
      value: ollamaMaxOutput.value,
      isSet: Boolean(ollamaMaxOutput.value),
      source: ollamaMaxOutput.source,
      lockedByEnv: ollamaMaxOutput.lockedByEnv,
      readOnly: ollamaMaxOutput.lockedByEnv,
      readOnlyReason: ollamaMaxOutput.lockedByEnv ? envLockReason : null,
      defaultValue: '2048',
      placeholder: '2048',
    },
    {
      key: 'OLLAMA_EMBEDDING_MAX_TOKENS',
      label: 'Ollama Embedding-Kontextlänge (max. Token)',
      description: 'Maximale Eingabelänge für lokale Ollama-Embedding-Modelle (128–32.768 Token).',
      category: 'ai_ocr',
      inputType: 'number',
      value: ollamaEmbedMax.value,
      isSet: Boolean(ollamaEmbedMax.value),
      source: ollamaEmbedMax.source,
      lockedByEnv: ollamaEmbedMax.lockedByEnv,
      readOnly: ollamaEmbedMax.lockedByEnv,
      readOnlyReason: ollamaEmbedMax.lockedByEnv ? envLockReason : null,
      defaultValue: '2048',
      placeholder: '2048',
    },
    {
      key: 'AI_PREFER_LLM_PROVIDER',
      label: 'LLM-Priorität (Text, OCR, Kategorisierung, Vision)',
      description:
        'Bevorzugter Anbieter für LLM-Aufgaben: auto, ollama oder openai-compatible. Fehlt ein LLM-Modell bei einem Anbieter, wird automatisch der andere genutzt.',
      category: 'ai_ocr',
      inputType: 'select',
      options: ['auto', 'ollama', 'openai-compatible'],
      value: aiPreferLlm.value,
      isSet: true,
      source: aiPreferLlm.source,
      lockedByEnv: aiPreferLlm.lockedByEnv,
      readOnly: aiPreferLlm.lockedByEnv,
      readOnlyReason: aiPreferLlm.lockedByEnv ? envLockReason : null,
      defaultValue: 'auto',
    },
    {
      key: 'AI_PREFER_EMBEDDING_PROVIDER',
      label: 'Embedding-Priorität (Semantische Vektorsuche)',
      description:
        'Bevorzugter Anbieter für Vektor-Embeddings: auto, ollama oder openai-compatible. Fehlt ein Embedding-Modell bei einem Anbieter, wird automatisch der andere genutzt.',
      category: 'ai_ocr',
      inputType: 'select',
      options: ['auto', 'ollama', 'openai-compatible'],
      value: aiPreferEmbedding.value,
      isSet: true,
      source: aiPreferEmbedding.source,
      lockedByEnv: aiPreferEmbedding.lockedByEnv,
      readOnly: aiPreferEmbedding.lockedByEnv,
      readOnlyReason: aiPreferEmbedding.lockedByEnv ? envLockReason : null,
      defaultValue: 'auto',
    },
    {
      key: 'AI_FALLBACK_ON_ERROR',
      label: 'Automatischer KI-Ausfall-Fallback',
      description:
        'Wechselt automatisch auf den zweiten Anbieter mit passendem Modell, wenn der priorisierte Server nicht erreichbar ist oder einen Fehler meldet.',
      category: 'ai_ocr',
      inputType: 'boolean',
      value: aiFallbackOnError.value === 'true' ? 'true' : 'false',
      isSet: true,
      source: aiFallbackOnError.source,
      lockedByEnv: aiFallbackOnError.lockedByEnv,
      readOnly: aiFallbackOnError.lockedByEnv,
      readOnlyReason: aiFallbackOnError.lockedByEnv ? envLockReason : null,
      defaultValue: 'false',
    },
    {
      key: 'AI_TRUNCATE_STRATEGY',
      label: 'Kürzungsstrategie bei langen Dokumenten',
      description:
        'Legt fest, wie zu lange Dokumente auf das Kontextlimit gekürzt werden: head_tail (Anfang + Ende) oder head (nur Anfang).',
      category: 'ai_ocr',
      inputType: 'select',
      options: ['head_tail', 'head'],
      value: aiTruncateStrategy.value,
      isSet: Boolean(aiTruncateStrategy.value),
      source: aiTruncateStrategy.source,
      lockedByEnv: aiTruncateStrategy.lockedByEnv,
      readOnly: aiTruncateStrategy.lockedByEnv,
      readOnlyReason: aiTruncateStrategy.lockedByEnv ? envLockReason : null,
      defaultValue: 'head_tail',
    },
    {
      key: 'OCR_LANGUAGE',
      label: 'OCR-Sprachpakete (Tesseract)',
      description: 'Sprachcodes für die integrierte Texterkennung (z. B. deu+eng, deu, eng, fra).',
      category: 'ai_ocr',
      inputType: 'text',
      value: ocrLang.value,
      isSet: Boolean(ocrLang.value),
      source: ocrLang.source,
      lockedByEnv: ocrLang.lockedByEnv,
      readOnly: ocrLang.lockedByEnv,
      readOnlyReason: ocrLang.lockedByEnv ? envLockReason : null,
      defaultValue: 'deu+eng',
      placeholder: 'deu+eng',
    },

    // --- API-Schlüssel & Zugangsdaten (AES-256-GCM verschlüsselt in DB oder ENV-Override) ---
    {
      key: 'OPENAI_API_KEY',
      label: 'OpenAI-kompatibler API-Schlüssel',
      description:
        'Bearer-Schlüssel für den konfigurierten OpenAI-kompatiblen Endpunkt. Wird bei Eingabe im Webinterface AES-256-GCM-verschlüsselt in der Datenbank gespeichert.',
      category: 'secrets',
      inputType: 'encrypted_db_secret',
      value: '',
      isSet: openAiKeyState.isSet,
      source: openAiKeyState.fromEnv ? 'env' : openAiKeyState.isSet ? 'system' : 'unset',
      lockedByEnv: openAiKeyState.fromEnv,
      readOnly: openAiKeyState.fromEnv,
      readOnlyReason: openAiKeyState.fromEnv ? envLockReason : null,
      defaultValue: '',
      placeholder: openAiKeyState.isSet
        ? '•••••••• (verschlüsselt gespeichert — leer lassen zum Beibehalten)'
        : 'API-Schlüssel verschlüsselt speichern',
    },
    {
      key: 'OLLAMA_API_KEY',
      label: 'Ollama API-Schlüssel (optional)',
      description:
        'Optionaler Bearer-Token, falls Ihr Ollama-Server über einen geschützten Reverse-Proxy erreichbar ist. Wird AES-256-GCM-verschlüsselt in der Datenbank gespeichert.',
      category: 'secrets',
      inputType: 'encrypted_db_secret',
      value: '',
      isSet: ollamaKeyState.isSet,
      source: ollamaKeyState.fromEnv ? 'env' : ollamaKeyState.isSet ? 'system' : 'unset',
      lockedByEnv: ollamaKeyState.fromEnv,
      readOnly: ollamaKeyState.fromEnv,
      readOnlyReason: ollamaKeyState.fromEnv ? envLockReason : null,
      defaultValue: '',
      placeholder: ollamaKeyState.isSet
        ? '•••••••• (verschlüsselt gespeichert — leer lassen zum Beibehalten)'
        : 'Optionales Bearer-Token speichern',
    },
    {
      key: 'SSO_CLIENT_SECRET',
      label: 'OIDC / SSO Client-Secret (globaler Fallback)',
      description:
        'Geheimer Client-Schlüssel für Single Sign-On (Pocket ID, Keycloak, Authentik, Entra ID). Wird AES-256-GCM-verschlüsselt in der Datenbank gespeichert.',
      category: 'secrets',
      inputType: 'encrypted_db_secret',
      value: '',
      isSet: ssoSecretState.isSet,
      source: ssoSecretState.fromEnv ? 'env' : ssoSecretState.isSet ? 'system' : 'unset',
      lockedByEnv: ssoSecretState.fromEnv,
      readOnly: ssoSecretState.fromEnv,
      readOnlyReason: ssoSecretState.fromEnv ? envLockReason : null,
      defaultValue: '',
      placeholder: ssoSecretState.isSet
        ? '•••••••• (verschlüsselt gespeichert — leer lassen zum Beibehalten)'
        : 'Client-Secret verschlüsselt speichern',
    },
    {
      key: 'CALDAV_PASSWORD',
      label: 'CalDAV-Passwort / App-Passwort (globaler Fallback)',
      description:
        'Optionales globales Passwort für CalDAV-Kalendersynchronisation (einzelne Kalenderquellen speichern ihr Passwort ebenfalls verschlüsselt in der Datenbank).',
      category: 'secrets',
      inputType: 'encrypted_db_secret',
      value: '',
      isSet: caldavSecretState.isSet,
      source: caldavSecretState.fromEnv ? 'env' : caldavSecretState.isSet ? 'system' : 'unset',
      lockedByEnv: caldavSecretState.fromEnv,
      readOnly: caldavSecretState.fromEnv,
      readOnlyReason: caldavSecretState.fromEnv ? envLockReason : null,
      defaultValue: '',
      placeholder: caldavSecretState.isSet
        ? '•••••••• (verschlüsselt gespeichert — leer lassen zum Beibehalten)'
        : 'CalDAV-Passwort verschlüsselt speichern',
    },
    {
      key: 'IMAP_PASSWORD',
      label: 'IMAP-Passwort / App-Passwort (globaler Fallback)',
      description:
        'Optionales globales Fallback-Passwort für IMAP-Postfächer (einzelne Postfächer speichern ihr Passwort ebenfalls verschlüsselt in der Datenbank).',
      category: 'secrets',
      inputType: 'encrypted_db_secret',
      value: '',
      isSet: imapSecretState.isSet,
      source: imapSecretState.fromEnv ? 'env' : imapSecretState.isSet ? 'system' : 'unset',
      lockedByEnv: imapSecretState.fromEnv,
      readOnly: imapSecretState.fromEnv,
      readOnlyReason: imapSecretState.fromEnv ? envLockReason : null,
      defaultValue: '',
      placeholder: imapSecretState.isSet
        ? '•••••••• (verschlüsselt gespeichert — leer lassen zum Beibehalten)'
        : 'IMAP-Passwort verschlüsselt speichern',
    },
    {
      key: 'STORAGE_S3_SECRET_KEY',
      label: 'S3 / Hetzner / MinIO Secret Access Key',
      description:
        'Geheimer S3-Zugriffsschlüssel für den externen Objektspeicher. Wird bei Eingabe im Webinterface AES-256-GCM-verschlüsselt in der Datenbank gespeichert.',
      category: 'secrets',
      inputType: 'encrypted_db_secret',
      value: '',
      isSet: storageStatus.s3SecretSet || s3SecretState.isSet,
      source: storageStatus.s3SecretFromEnv
        ? 'env'
        : storageStatus.s3SecretSet || s3SecretState.isSet
          ? 'system'
          : 'unset',
      lockedByEnv: storageStatus.s3SecretFromEnv,
      readOnly: storageStatus.s3SecretFromEnv,
      readOnlyReason: storageStatus.s3SecretFromEnv ? envLockReason : null,
      defaultValue: '',
      placeholder:
        storageStatus.s3SecretSet || s3SecretState.isSet
          ? '•••••••• (verschlüsselt gespeichert — leer lassen zum Beibehalten)'
          : 'S3 Secret Access Key verschlüsselt speichern',
    },
    {
      key: 'STORAGE_WEBDAV_PASSWORD',
      label: 'WebDAV-Passwort / App-Passwort',
      description:
        'Geheimes Passwort für den externen WebDAV-Speicher (Nextcloud, Storage Box). Wird bei Eingabe im Webinterface AES-256-GCM-verschlüsselt in der Datenbank gespeichert.',
      category: 'secrets',
      inputType: 'encrypted_db_secret',
      value: '',
      isSet: storageStatus.webdavPasswordSet || webdavSecretState.isSet,
      source: storageStatus.webdavPasswordFromEnv
        ? 'env'
        : storageStatus.webdavPasswordSet || webdavSecretState.isSet
          ? 'system'
          : 'unset',
      lockedByEnv: storageStatus.webdavPasswordFromEnv,
      readOnly: storageStatus.webdavPasswordFromEnv,
      readOnlyReason: storageStatus.webdavPasswordFromEnv ? envLockReason : null,
      defaultValue: '',
      placeholder:
        storageStatus.webdavPasswordSet || webdavSecretState.isSet
          ? '•••••••• (verschlüsselt gespeichert — leer lassen zum Beibehalten)'
          : 'WebDAV-Passwort verschlüsselt speichern',
    },

    // --- Master-Verschlüsselungsschlüssel & Boot-Secrets (streng nur Server-ENV) ---
    {
      key: 'SECRETS_ENCRYPTION_KEY',
      label: 'AES-256 Master-Schlüssel (Datenbank-Secrets & Passwörter)',
      description:
        'Optionaler dedizierter 256-Bit-Schlüssel (64 Hex-Zeichen oder Passphrase) zur AES-256-GCM-Verschlüsselung aller im Webinterface gespeicherten Passwörter/Secrets (CalDAV, IMAP, S3, WebDAV, SSO, KI). Fällt ohne Angabe automatisch kryptografisch getrennt auf STORAGE_ENCRYPTION_KEY zurück.',
      category: 'secrets',
      inputType: 'server_secret_only',
      value: '',
      isSet: isEnvVarSet('SECRETS_ENCRYPTION_KEY'),
      source: isEnvVarSet('SECRETS_ENCRYPTION_KEY') ? 'env' : 'unset',
      lockedByEnv: isEnvVarSet('SECRETS_ENCRYPTION_KEY'),
      readOnly: true,
      readOnlyReason: secretOnlyReason,
      defaultValue: '',
    },
    {
      key: 'STORAGE_ENCRYPTION_KEY',
      label: 'AES-256 Master-Schlüssel (Externer Dateispeicher & Secret-Fallback)',
      description:
        'Verpflichtender 256-Bit-Schlüssel (64 Hex-Zeichen oder Passphrase) für AES-256-GCM und anonymisierte Objektnamen auf S3/MinIO/Hetzner und WebDAV. Dient zugleich als dauerhafter Fallback-Master-Schlüssel für DB-Secrets und PDF-Passwortlisten.',
      category: 'secrets',
      inputType: 'server_secret_only',
      value: '',
      isSet: storageStatus.hasEncryptionKey,
      source: storageStatus.encryptionKeyFromEnv ? 'env' : 'unset',
      lockedByEnv: storageStatus.encryptionKeyFromEnv,
      readOnly: true,
      readOnlyReason: secretOnlyReason,
      defaultValue: '',
    },
    {
      key: 'PDF_PASSWORD_ENCRYPTION_KEY',
      label: 'AES-256 Schlüssel (Benutzer-PDF-Passwortlisten)',
      description:
        'Optionaler 256-Bit-Schlüssel (64 Hex-Zeichen oder Passphrase) zur verschlüsselten Speicherung der persönlichen PDF-Passwortlisten (max. 10 pro Nutzer). Fällt ohne Angabe automatisch kryptografisch getrennt auf STORAGE_ENCRYPTION_KEY zurück.',
      category: 'secrets',
      inputType: 'server_secret_only',
      value: '',
      isSet: isEnvVarSet('PDF_PASSWORD_ENCRYPTION_KEY'),
      source: isEnvVarSet('PDF_PASSWORD_ENCRYPTION_KEY') ? 'env' : 'unset',
      lockedByEnv: isEnvVarSet('PDF_PASSWORD_ENCRYPTION_KEY'),
      readOnly: true,
      readOnlyReason: secretOnlyReason,
      defaultValue: '',
    },
    {
      key: 'ADMIN_INITIAL_PASSWORD',
      label: 'Initiales Admin-Passwort (Ersteinrichtung)',
      description: 'Optionaler Server-Override zum automatischen Anlegen des ersten Administrators bei leerer Datenbank.',
      category: 'secrets',
      inputType: 'server_secret_only',
      value: '',
      isSet: isEnvVarSet('ADMIN_INITIAL_PASSWORD'),
      source: isEnvVarSet('ADMIN_INITIAL_PASSWORD') ? 'env' : 'unset',
      lockedByEnv: isEnvVarSet('ADMIN_INITIAL_PASSWORD'),
      readOnly: true,
      readOnlyReason: secretOnlyReason,
      defaultValue: '',
    },
  ];

  return entries;
}

export async function updateSystemVariables(
  db: DbAdapter,
  updates: Record<string, string | boolean | number | null | undefined>
): Promise<{
  variables: SystemVariableEntry[];
  skippedEnvLocked: string[];
  dbSwitched: boolean;
}> {
  const skippedEnvLocked: string[] = [];
  const dbLocks = getDbEnvLocks();
  let dbSwitched = false;

  // Reject any attempt to set master encryption keys or boot secrets via HTTP
  const containerRuntimeKeys = new Set(['PUID', 'PGID', 'TZ']);
  for (const key of Object.keys(updates)) {
    if (SERVER_SECRET_ONLY_KEYS.has(key)) {
      throw new Error(
        `${key} ist ein Master-Schlüssel/Boot-Secret und kann aus Sicherheitsgründen ausschließlich über Server-Umgebungsvariablen konfiguriert werden.`
      );
    }
    if (containerRuntimeKeys.has(key)) {
      skippedEnvLocked.push(key);
    }
  }

  // 0. Validate & persist AES-256-GCM encrypted DB-backed secrets
  for (const secretKey of ENCRYPTED_DB_SECRET_KEYS) {
    if (!(secretKey in updates)) continue;
    const raw = updates[secretKey];
    if (raw === undefined) continue;

    if (isEnvVarSet(secretKey)) {
      skippedEnvLocked.push(secretKey);
      continue;
    }

    if (raw === null) {
      if (secretKey === 'STORAGE_S3_SECRET_KEY') {
        await saveStorageSecretsToDb(db, { s3SecretKey: null });
      } else if (secretKey === 'STORAGE_WEBDAV_PASSWORD') {
        await saveStorageSecretsToDb(db, { webdavPassword: null });
      } else {
        await setDbEncryptedAppSecret(db, secretKey, null);
      }
      continue;
    }

    const strVal = String(raw);
    if (strVal.length === 0) {
      // Empty draft string means "keep unchanged"
      continue;
    }
    if (strVal.length > 1024) {
      throw new Error(`${secretKey} darf maximal 1024 Zeichen lang sein.`);
    }

    if (secretKey === 'STORAGE_S3_SECRET_KEY') {
      await saveStorageSecretsToDb(db, { s3SecretKey: strVal });
    } else if (secretKey === 'STORAGE_WEBDAV_PASSWORD') {
      await saveStorageSecretsToDb(db, { webdavPassword: strVal });
    } else {
      await setDbEncryptedAppSecret(db, secretKey, strVal);
    }
  }

  // 1. Validate & apply app_settings-backed variables
  const appSettingKeys: AppSettingEnvKey[] = [
    'APP_URL',
    'OPENAI_API_BASE_URL',
    'OPENAI_LLM_MODEL',
    'OPENAI_EMBEDDING_MODEL',
    'OPENAI_CONTEXT_MAX_TOKENS',
    'OPENAI_MAX_OUTPUT_TOKENS',
    'OPENAI_EMBEDDING_MAX_TOKENS',
    'OLLAMA_API_BASE_URL',
    'OLLAMA_LLM_MODEL',
    'OLLAMA_EMBEDDING_MODEL',
    'OLLAMA_CONTEXT_MAX_TOKENS',
    'OLLAMA_MAX_OUTPUT_TOKENS',
    'OLLAMA_EMBEDDING_MAX_TOKENS',
    'AI_PREFER_LLM_PROVIDER',
    'AI_PREFER_EMBEDDING_PROVIDER',
    'AI_FALLBACK_ON_ERROR',
    'AI_CONTEXT_MAX_TOKENS',
    'AI_MAX_OUTPUT_TOKENS',
    'AI_EMBEDDING_MAX_TOKENS',
    'AI_TRUNCATE_STRATEGY',
    'OCR_LANGUAGE',
    'EMAIL_LEDGER_RETENTION_DAYS',
    'TRASH_RETENTION_DAYS',
    'MAX_UPLOAD_MB',
    'AUTH_LOCAL_LOGIN_ENABLED',
  ];

  for (const envKey of appSettingKeys) {
    if (!(envKey in updates)) continue;
    const raw = updates[envKey];
    if (raw === undefined) continue;

    if (isEnvVarSet(envKey)) {
      skippedEnvLocked.push(envKey);
      continue;
    }

    const strVal = raw === null ? '' : String(raw).trim();

    if (envKey === 'APP_URL' && strVal.length > 0) {
      let parsed: URL;
      try {
        parsed = new URL(strVal);
      } catch {
        throw new Error('APP_URL muss eine gültige URL sein (z. B. https://archiv.firma.de).');
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('APP_URL erlaubt nur http:// oder https://.');
      }
      await upsertAppSetting(db, 'app_url', parsed.toString().replace(/\/+$/, ''));
      continue;
    }

    if (
      (envKey === 'OPENAI_API_BASE_URL' || envKey === 'OLLAMA_API_BASE_URL') &&
      strVal.length > 0
    ) {
      assertSafeExternalUrl(strVal);
      await upsertAppSetting(db, APP_SETTING_KEY_MAP[envKey].dbKey, strVal.replace(/\/+$/, ''));
      continue;
    }

    if (envKey === 'OCR_LANGUAGE') {
      const lang = strVal || 'deu+eng';
      if (!/^[a-z]{3}(\+[a-z]{3}){0,4}$/.test(lang)) {
        throw new Error('OCR_LANGUAGE muss gültige ISO-Sprachcodes enthalten (z. B. deu+eng oder deu).');
      }
      await upsertAppSetting(db, 'ocr_language', lang);
      continue;
    }

    if (envKey === 'EMAIL_LEDGER_RETENTION_DAYS') {
      const n = strVal === '' ? 0 : Number(strVal);
      if (!Number.isInteger(n) || (n !== 0 && (n < 7 || n > 36500))) {
        throw new Error(
          'EMAIL_LEDGER_RETENTION_DAYS muss 0 (für immer) oder eine ganze Zahl zwischen 7 und 36500 Tagen sein.'
        );
      }
      await upsertAppSetting(db, 'email_ledger_retention_days', String(n));
      continue;
    }

    if (envKey === 'TRASH_RETENTION_DAYS') {
      const n = strVal === '' ? 30 : Number(strVal);
      if (!Number.isInteger(n) || (n !== 0 && (n < 1 || n > 3650))) {
        throw new Error(
          'TRASH_RETENTION_DAYS muss 0 (niemals automatisch löschen) oder eine ganze Zahl zwischen 1 und 3650 Tagen sein.'
        );
      }
      await upsertAppSetting(db, 'trash_retention_days', String(n));
      continue;
    }

    if (envKey === 'MAX_UPLOAD_MB') {
      const n = strVal === '' ? DEFAULT_MAX_UPLOAD_MB : Number(strVal);
      if (!Number.isInteger(n) || n < MIN_MAX_UPLOAD_MB || n > MAX_MAX_UPLOAD_MB) {
        throw new Error(
          `MAX_UPLOAD_MB muss eine ganze Zahl zwischen ${MIN_MAX_UPLOAD_MB} und ${MAX_MAX_UPLOAD_MB} MB sein.`
        );
      }
      await upsertAppSetting(db, 'max_upload_mb', String(n));
      continue;
    }

    if (
      envKey === 'AI_CONTEXT_MAX_TOKENS' ||
      envKey === 'OPENAI_CONTEXT_MAX_TOKENS' ||
      envKey === 'OLLAMA_CONTEXT_MAX_TOKENS'
    ) {
      const def = envKey === 'OPENAI_CONTEXT_MAX_TOKENS' ? 32768 : 8192;
      const n = strVal ? Number(strVal) : def;
      if (!Number.isInteger(n) || n < 512 || n > 262144) {
        throw new Error(`${envKey} muss eine ganze Zahl zwischen 512 und 262144 sein.`);
      }
      await upsertAppSetting(db, APP_SETTING_KEY_MAP[envKey].dbKey, String(n));
      continue;
    }

    if (
      envKey === 'AI_MAX_OUTPUT_TOKENS' ||
      envKey === 'OPENAI_MAX_OUTPUT_TOKENS' ||
      envKey === 'OLLAMA_MAX_OUTPUT_TOKENS'
    ) {
      const def = envKey === 'OPENAI_MAX_OUTPUT_TOKENS' ? 4096 : 2048;
      const n = strVal ? Number(strVal) : def;
      if (!Number.isInteger(n) || n < 128 || n > 32768) {
        throw new Error(`${envKey} muss eine ganze Zahl zwischen 128 und 32768 sein.`);
      }
      await upsertAppSetting(db, APP_SETTING_KEY_MAP[envKey].dbKey, String(n));
      continue;
    }

    if (
      envKey === 'AI_EMBEDDING_MAX_TOKENS' ||
      envKey === 'OPENAI_EMBEDDING_MAX_TOKENS' ||
      envKey === 'OLLAMA_EMBEDDING_MAX_TOKENS'
    ) {
      const def = envKey === 'OPENAI_EMBEDDING_MAX_TOKENS' ? 8192 : 2048;
      const n = strVal ? Number(strVal) : def;
      if (!Number.isInteger(n) || n < 128 || n > 32768) {
        throw new Error(`${envKey} muss eine ganze Zahl zwischen 128 und 32768 sein.`);
      }
      await upsertAppSetting(db, APP_SETTING_KEY_MAP[envKey].dbKey, String(n));
      continue;
    }

    if (envKey === 'AI_PREFER_LLM_PROVIDER' || envKey === 'AI_PREFER_EMBEDDING_PROVIDER') {
      const pref = strVal || 'auto';
      if (pref !== 'auto' && pref !== 'ollama' && pref !== 'openai-compatible') {
        throw new Error(`${envKey} erlaubt nur „auto“, „ollama“ oder „openai-compatible“.`);
      }
      await upsertAppSetting(db, APP_SETTING_KEY_MAP[envKey].dbKey, pref);
      continue;
    }

    if (envKey === 'AI_FALLBACK_ON_ERROR') {
      const enabled = strVal === 'true' || strVal === '1';
      await upsertAppSetting(db, 'ai_fallback_on_error', enabled ? 'true' : 'false');
      continue;
    }

    if (envKey === 'AUTH_LOCAL_LOGIN_ENABLED') {
      const enabled = parseLocalLoginEnabledFlag(strVal, true);
      if (!enabled) {
        const activeSso = await db.get<{ count: number }>(
          'SELECT COUNT(*) as count FROM sso_providers WHERE enabled = 1'
        );
        if ((activeSso?.count || 0) === 0) {
          throw new Error(
            'Der lokale Login kann erst deaktiviert werden, wenn mindestens ein aktiver SSO-Anbieter konfiguriert ist.'
          );
        }
      }
      await upsertAppSetting(db, 'auth_local_login_enabled', enabled ? 'true' : 'false');
      continue;
    }

    if (envKey === 'AI_TRUNCATE_STRATEGY') {
      const strat = strVal || 'head_tail';
      if (strat !== 'head_tail' && strat !== 'head') {
        throw new Error('AI_TRUNCATE_STRATEGY erlaubt nur „head_tail“ oder „head“.');
      }
      await upsertAppSetting(db, 'ai_truncate_strategy', strat);
      continue;
    }

    if (
      envKey === 'OPENAI_LLM_MODEL' ||
      envKey === 'OPENAI_EMBEDDING_MODEL' ||
      envKey === 'OLLAMA_LLM_MODEL' ||
      envKey === 'OLLAMA_EMBEDDING_MODEL'
    ) {
      if (strVal.length > 120) {
        throw new Error(`${envKey} darf maximal 120 Zeichen lang sein.`);
      }
      await upsertAppSetting(db, APP_SETTING_KEY_MAP[envKey].dbKey, strVal);
      continue;
    }

    // Empty value clears the override back to default
    await upsertAppSetting(db, APP_SETTING_KEY_MAP[envKey].dbKey, strVal);
  }

  // 2. Validate & apply DB-config-backed variables
  const dbKeys = [
    'DB_DRIVER',
    'SQLITE_PATH',
    'MARIADB_HOST',
    'MARIADB_PORT',
    'MARIADB_USER',
    'MARIADB_DATABASE',
    'MARIADB_SSL',
    'MARIADB_PASSWORD',
  ] as const;

  const hasDbUpdates = dbKeys.some((k) => k in updates && updates[k] !== undefined);
  if (hasDbUpdates) {
    const currentPersisted = loadPersistedDbConfig();
    const nextCfg = {
      activeDriver: currentPersisted.activeDriver,
      sqliteFilename: currentPersisted.sqliteFilename,
      mariadb: { ...currentPersisted.mariadb },
    };

    let desiredDriver: DbDriver | null = null;
    let desiredSqliteChanged = false;
    let runtimePwd: string | undefined;

    if ('DB_DRIVER' in updates && updates.DB_DRIVER !== undefined) {
      if (dbLocks.DB_DRIVER) {
        skippedEnvLocked.push('DB_DRIVER');
      } else {
        const drv = String(updates.DB_DRIVER).trim().toLowerCase();
        if (drv !== 'sqlite' && drv !== 'mariadb') {
          throw new Error('DB_DRIVER muss entweder „sqlite“ oder „mariadb“ sein.');
        }
        desiredDriver = drv;
      }
    }

    if ('SQLITE_PATH' in updates && updates.SQLITE_PATH !== undefined) {
      if (dbLocks.SQLITE_PATH) {
        skippedEnvLocked.push('SQLITE_PATH');
      } else {
        const safe = resolveSafeSqlitePath(String(updates.SQLITE_PATH || 'archivium.db'));
        if (safe.filename !== nextCfg.sqliteFilename) {
          nextCfg.sqliteFilename = safe.filename;
          desiredSqliteChanged = true;
        }
      }
    }

    if ('MARIADB_HOST' in updates && updates.MARIADB_HOST !== undefined) {
      if (dbLocks.MARIADB_HOST) {
        skippedEnvLocked.push('MARIADB_HOST');
      } else {
        const host = String(updates.MARIADB_HOST || '').trim();
        if (host.length > 255 || /\s/.test(host)) {
          throw new Error('MARIADB_HOST enthält ungültige Zeichen.');
        }
        nextCfg.mariadb.host = host;
      }
    }

    if ('MARIADB_PORT' in updates && updates.MARIADB_PORT !== undefined) {
      if (dbLocks.MARIADB_PORT) {
        skippedEnvLocked.push('MARIADB_PORT');
      } else {
        const port = Number(updates.MARIADB_PORT);
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          throw new Error('MARIADB_PORT muss zwischen 1 und 65535 liegen.');
        }
        nextCfg.mariadb.port = port;
      }
    }

    if ('MARIADB_USER' in updates && updates.MARIADB_USER !== undefined) {
      if (dbLocks.MARIADB_USER) {
        skippedEnvLocked.push('MARIADB_USER');
      } else {
        const user = String(updates.MARIADB_USER || '').trim();
        if (user.length > 128) {
          throw new Error('MARIADB_USER darf maximal 128 Zeichen lang sein.');
        }
        nextCfg.mariadb.user = user;
      }
    }

    if ('MARIADB_DATABASE' in updates && updates.MARIADB_DATABASE !== undefined) {
      if (dbLocks.MARIADB_DATABASE) {
        skippedEnvLocked.push('MARIADB_DATABASE');
      } else {
        const database = String(updates.MARIADB_DATABASE || 'archivium').trim();
        if (!/^[a-zA-Z0-9_]{1,64}$/.test(database)) {
          throw new Error(
            'MARIADB_DATABASE darf nur Buchstaben, Ziffern und Unterstriche enthalten (max. 64 Zeichen).'
          );
        }
        nextCfg.mariadb.database = database;
      }
    }

    if ('MARIADB_SSL' in updates && updates.MARIADB_SSL !== undefined) {
      if (dbLocks.MARIADB_SSL) {
        skippedEnvLocked.push('MARIADB_SSL');
      } else {
        const v = updates.MARIADB_SSL;
        nextCfg.mariadb.ssl = v === true || String(v).trim().toLowerCase() === 'true';
      }
    }

    if ('MARIADB_PASSWORD' in updates && updates.MARIADB_PASSWORD !== undefined) {
      if (dbLocks.MARIADB_PASSWORD) {
        skippedEnvLocked.push('MARIADB_PASSWORD');
      } else {
        const pwd = String(updates.MARIADB_PASSWORD || '');
        if (pwd.length > 0) {
          runtimePwd = pwd;
          setRuntimeMariaDbPassword(pwd);
        }
      }
    }

    const effectiveTargetDriver = desiredDriver ?? nextCfg.activeDriver;
    const needsSwitch =
      (desiredDriver !== null && desiredDriver !== currentPersisted.activeDriver) ||
      (effectiveTargetDriver === 'sqlite' && desiredSqliteChanged);

    if (needsSwitch) {
      if (effectiveTargetDriver === 'mariadb') {
        const validatedMaria = validateMariaDbConfig(nextCfg.mariadb);
        await switchActiveDatabase({
          driver: 'mariadb',
          mariadb: validatedMaria,
          mariadbPassword: runtimePwd,
        });
      } else {
        await switchActiveDatabase({
          driver: 'sqlite',
          sqliteFilename: nextCfg.sqliteFilename,
        });
      }
      dbSwitched = true;
      await hydrateStorageSecretsFromDb(db);
    } else {
      savePersistedDbConfig(nextCfg);
    }
  }

  const variables = await getSystemVariablesSnapshot(db);
  return { variables, skippedEnvLocked, dbSwitched };
}
