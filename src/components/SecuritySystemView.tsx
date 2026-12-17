import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Check,
  Clock,
  Copy,
  Cpu,
  Database,
  Download,
  FileText,
  FolderInput,
  Globe,
  HardDrive,
  KeyRound,
  Lock,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { apiRequest, downloadAuthenticatedFile, formatBytes } from '../lib/api';
import type {
  AiConnectionTestResult,
  DatabaseConversionReport,
  DatabasePublicStatus,
  DirectoryUser,
  EmailLedgerPurgeResult,
  EmailLedgerStats,
  LocalImportInspection,
  LocalImportRunResult,
  MariaDbTestResult,
  OidcProviderTestReport,
  SsoProviderRecord,
  StorageDriver,
  StorageMigrationReport,
  StoragePublicStatus,
  StorageTestResult,
  SystemSettingsPayload,
  SystemVariableEntry,
  TrashPurgeResult,
  TrashStats,
  UserGroup,
} from '../types';

export type SystemSection = 'ai' | 'sso' | 'database' | 'storage' | 'local_import' | 'variables';

interface SecuritySystemViewProps {
  groups: UserGroup[];
  users: DirectoryUser[];
  canManageAi: boolean;
  canManageSettings: boolean;
  canManageDocuments: boolean;
  systemSettings: SystemSettingsPayload | null;
  initialSection?: SystemSection | null;
  onConsumeInitialSection?: () => void;
  onRefreshAll: () => void;
}

export function SecuritySystemView({
  groups,
  users,
  canManageAi,
  canManageSettings,
  canManageDocuments,
  systemSettings,
  initialSection,
  onConsumeInitialSection,
  onRefreshAll,
}: SecuritySystemViewProps) {
  const canEditAi = canManageAi || canManageSettings;
  const canUseLocalImport = canManageSettings && canManageDocuments;
  const availableSections: Array<{ key: SystemSection; label: string }> = [
    ...(canEditAi ? [{ key: 'ai' as const, label: 'KI & OCR-Pipeline' }] : []),
    ...(canManageSettings
      ? [
          { key: 'sso' as const, label: 'SSO (OIDC / SAML)' },
          { key: 'database' as const, label: 'Datenbank (SQLite / MariaDB)' },
          { key: 'storage' as const, label: 'Dateispeicher (S3 / WebDAV)' },
          ...(canUseLocalImport
            ? [{ key: 'local_import' as const, label: 'Ordner-Import' }]
            : []),
          { key: 'variables' as const, label: 'Systemvariablen' },
        ]
      : []),
  ];

  const [section, setSection] = useState<SystemSection>(
    () =>
      initialSection && availableSections.some((s) => s.key === initialSection)
        ? initialSection
        : (availableSections[0]?.key ?? 'ai')
  );
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (initialSection && availableSections.some((s) => s.key === initialSection)) {
      setSection(initialSection);
      onConsumeInitialSection?.();
    }
  }, [initialSection, canEditAi, canManageSettings, canUseLocalImport]);

  useEffect(() => {
    if (!availableSections.some((s) => s.key === section)) {
      if (availableSections[0]) {
        setSection(availableSections[0].key);
      }
    }
  }, [section, canEditAi, canManageSettings, canUseLocalImport]);

  // SSO state
  const [ssoProviders, setSsoProviders] = useState<SsoProviderRecord[]>([]);
  const [ssoSecretConfigured, setSsoSecretConfigured] = useState(false);
  const [ssoSupportedAlgorithms, setSsoSupportedAlgorithms] = useState<string[]>([
    'ML-DSA-65',
    'ML-DSA-87',
    'ML-DSA-44',
    'RS256',
    'RS384',
    'RS512',
    'PS256',
    'PS384',
    'PS512',
    'ES256',
    'ES384',
    'ES512',
    'EdDSA',
  ]);
  const [ssoPostQuantumAlgorithms, setSsoPostQuantumAlgorithms] = useState<string[]>([
    'ML-DSA-65',
    'ML-DSA-87',
    'ML-DSA-44',
  ]);
  const [testingSsoId, setTestingSsoId] = useState<number | null>(null);
  const [ssoTestResults, setSsoTestResults] = useState<Record<number, OidcProviderTestReport>>({});
  const [copiedSsoCallbackId, setCopiedSsoCallbackId] = useState<number | null>(null);
  const [copiedSsoLogoutId, setCopiedSsoLogoutId] = useState<number | null>(null);
  const [ssoName, setSsoName] = useState('');
  const [ssoType, setSsoType] = useState<'oidc' | 'saml'>('oidc');
  const [ssoIssuer, setSsoIssuer] = useState('');
  const [ssoClientId, setSsoClientId] = useState('');
  const [ssoClientSecret, setSsoClientSecret] = useState('');
  const [ssoGroupClaim, setSsoGroupClaim] = useState('groups');
  const [ssoDefaultGroupId, setSsoDefaultGroupId] = useState<string>('');
  const [editingSsoSecretId, setEditingSsoSecretId] = useState<number | null>(null);
  const [editingSsoSecretValue, setEditingSsoSecretValue] = useState('');
  const [savingSsoSecretId, setSavingSsoSecretId] = useState<number | null>(null);
  const [savingLocalLogin, setSavingLocalLogin] = useState(false);

  // AI settings state
  const [aiEnabled, setAiEnabled] = useState(systemSettings?.settings?.ai_enabled ?? true);
  const [autoCategorize, setAutoCategorize] = useState(
    systemSettings?.settings?.ai_auto_categorize ?? true
  );
  const [autoCalendar, setAutoCalendar] = useState(
    systemSettings?.settings?.ai_auto_calendar ?? true
  );
  const [autoEmbed, setAutoEmbed] = useState(systemSettings?.settings?.ai_auto_embed ?? true);
  const [ocrFallbackOnEmpty, setOcrFallbackOnEmpty] = useState(
    systemSettings?.settings?.ai_ocr_fallback ?? true
  );
  const [preferLlmProvider, setPreferLlmProvider] = useState<
    'auto' | 'openai-compatible' | 'ollama'
  >(
    systemSettings?.settings?.ai_prefer_llm_provider ??
      systemSettings?.settings?.ai_prefer_provider ??
      'auto'
  );
  const [preferEmbeddingProvider, setPreferEmbeddingProvider] = useState<
    'auto' | 'openai-compatible' | 'ollama'
  >(
    systemSettings?.settings?.ai_prefer_embedding_provider ??
      systemSettings?.settings?.ai_prefer_provider ??
      'auto'
  );
  const [aiFallbackOnError, setAiFallbackOnError] = useState<boolean>(
    systemSettings?.settings?.ai_fallback_on_error ?? false
  );
  const [openaiApiBaseUrl, setOpenaiApiBaseUrl] = useState(
    systemSettings?.settings?.openai_api_base_url ?? ''
  );
  const [openaiApiKeyInput, setOpenaiApiKeyInput] = useState('');
  const [openaiLlmModel, setOpenaiLlmModel] = useState(
    systemSettings?.settings?.openai_llm_model ?? 'gpt-4o-mini'
  );
  const [openaiEmbeddingModel, setOpenaiEmbeddingModel] = useState(
    systemSettings?.settings?.openai_embedding_model ?? 'text-embedding-3-small'
  );
  const [openaiContextMaxTokens, setOpenaiContextMaxTokens] = useState(
    String(systemSettings?.settings?.openai_context_max_tokens ?? 32768)
  );
  const [openaiMaxOutputTokens, setOpenaiMaxOutputTokens] = useState(
    String(systemSettings?.settings?.openai_max_output_tokens ?? 4096)
  );
  const [openaiEmbeddingMaxTokens, setOpenaiEmbeddingMaxTokens] = useState(
    String(systemSettings?.settings?.openai_embedding_max_tokens ?? 8192)
  );
  const [ollamaApiBaseUrl, setOllamaApiBaseUrl] = useState(
    systemSettings?.settings?.ollama_api_base_url ?? ''
  );
  const [ollamaApiKeyInput, setOllamaApiKeyInput] = useState('');
  const [ollamaLlmModel, setOllamaLlmModel] = useState(
    systemSettings?.settings?.ollama_llm_model ?? 'llama3.2'
  );
  const [ollamaEmbeddingModel, setOllamaEmbeddingModel] = useState(
    systemSettings?.settings?.ollama_embedding_model ?? 'nomic-embed-text'
  );
  const [ollamaContextMaxTokens, setOllamaContextMaxTokens] = useState(
    String(systemSettings?.settings?.ollama_context_max_tokens ?? 8192)
  );
  const [ollamaMaxOutputTokens, setOllamaMaxOutputTokens] = useState(
    String(systemSettings?.settings?.ollama_max_output_tokens ?? 2048)
  );
  const [ollamaEmbeddingMaxTokens, setOllamaEmbeddingMaxTokens] = useState(
    String(systemSettings?.settings?.ollama_embedding_max_tokens ?? 2048)
  );
  const [ocrLanguage, setOcrLanguage] = useState(
    systemSettings?.settings?.ocr_language ?? 'deu+eng'
  );
  const [aiTruncateStrategy, setAiTruncateStrategy] = useState<'head_tail' | 'head'>(
    systemSettings?.settings?.ai_truncate_strategy ?? 'head_tail'
  );
  const [aiTesting, setAiTesting] = useState<'openai-compatible' | 'ollama' | null>(null);
  const [aiTestResult, setAiTestResult] = useState<AiConnectionTestResult | null>(null);

  // System variables state
  const [systemVariables, setSystemVariables] = useState<SystemVariableEntry[]>([]);
  const [varDrafts, setVarDrafts] = useState<Record<string, string>>({});
  const [varsLoading, setVarsLoading] = useState(false);
  const [varsSaving, setVarsSaving] = useState(false);

  // Database (MariaDB configurator, switching & bidirectional conversion) state
  const [mariaHost, setMariaHost] = useState(systemSettings?.db?.mariadb.host ?? '127.0.0.1');
  const [mariaPort, setMariaPort] = useState(String(systemSettings?.db?.mariadb.port ?? 3306));
  const [mariaUser, setMariaUser] = useState(systemSettings?.db?.mariadb.user ?? 'archivium');
  const [mariaDatabase, setMariaDatabase] = useState(
    systemSettings?.db?.mariadb.database ?? 'archivium'
  );
  const [mariaSsl, setMariaSsl] = useState(systemSettings?.db?.mariadb.ssl ?? false);
  const [mariaPassword, setMariaPassword] = useState('');
  const [dbBusy, setDbBusy] = useState<'test' | 'save' | 'switch' | 'convert' | null>(null);
  const [mariaTestResult, setMariaTestResult] = useState<MariaDbTestResult | null>(null);
  const [envCopied, setEnvCopied] = useState(false);

  // Bidirectional converter state
  const [convertDirection, setConvertDirection] = useState<
    'sqlite_to_mariadb' | 'mariadb_to_sqlite'
  >(systemSettings?.db?.activeDriver === 'mariadb' ? 'mariadb_to_sqlite' : 'sqlite_to_mariadb');
  const [targetSqliteFilename, setTargetSqliteFilename] = useState(
    systemSettings?.db?.sqliteFilename ?? 'archivium.db'
  );
  const [truncateTarget, setTruncateTarget] = useState(true);
  const [switchAfterConvert, setSwitchAfterConvert] = useState(true);
  const [conversionReport, setConversionReport] = useState<DatabaseConversionReport | null>(null);

  // Email ledger retention policy state
  const RETENTION_PRESET_VALUES = new Set(['0', '90', '180', '365', '730', '1095', '1825', '3650']);
  const initialRetention = String(
    systemSettings?.emailLedger?.retentionDays ??
      systemSettings?.settings?.email_ledger_retention_days ??
      0
  );
  const [ledgerPreset, setLedgerPreset] = useState<string>(
    RETENTION_PRESET_VALUES.has(initialRetention) ? initialRetention : 'custom'
  );
  const [ledgerCustomDays, setLedgerCustomDays] = useState<string>(
    initialRetention === '0' ? '365' : initialRetention
  );
  const [ledgerStats, setLedgerStats] = useState<EmailLedgerStats | null>(
    systemSettings?.emailLedger ?? null
  );
  const [ledgerBusy, setLedgerBusy] = useState<'save' | 'purge' | null>(null);
  const [lastPurgeResult, setLastPurgeResult] = useState<EmailLedgerPurgeResult | null>(null);

  // Trash retention policy state
  const TRASH_RETENTION_PRESET_VALUES = new Set(['0', '7', '14', '30', '60', '90', '180', '365']);
  const initialTrashRetention = String(
    systemSettings?.trash?.retentionDays ??
      systemSettings?.settings?.trash_retention_days ??
      30
  );
  const [trashPreset, setTrashPreset] = useState<string>(
    TRASH_RETENTION_PRESET_VALUES.has(initialTrashRetention) ? initialTrashRetention : 'custom'
  );
  const [trashCustomDays, setTrashCustomDays] = useState<string>(
    initialTrashRetention === '0' ? '30' : initialTrashRetention
  );
  const [trashStats, setTrashStats] = useState<TrashStats | null>(systemSettings?.trash ?? null);
  const [trashBusy, setTrashBusy] = useState<'save' | 'purge' | null>(null);
  const [lastTrashPurgeResult, setLastTrashPurgeResult] = useState<TrashPurgeResult | null>(null);

  // External encrypted document storage (Local / S3 Hetzner MinIO / WebDAV) state
  const [storageDriver, setStorageDriver] = useState<StorageDriver>(
    systemSettings?.storage?.activeDriver ?? 'local'
  );
  const [s3Endpoint, setS3Endpoint] = useState(systemSettings?.storage?.s3.endpoint ?? '');
  const [s3Region, setS3Region] = useState(systemSettings?.storage?.s3.region ?? 'fsn1');
  const [s3Bucket, setS3Bucket] = useState(systemSettings?.storage?.s3.bucket ?? '');
  const [s3Prefix, setS3Prefix] = useState(systemSettings?.storage?.s3.prefix ?? 'archivium');
  const [s3AccessKeyId, setS3AccessKeyId] = useState(
    systemSettings?.storage?.s3.accessKeyId ?? ''
  );
  const [s3SecretKey, setS3SecretKey] = useState('');
  const [s3ForcePathStyle, setS3ForcePathStyle] = useState(
    systemSettings?.storage?.s3.forcePathStyle ?? true
  );
  const [webdavUrl, setWebdavUrl] = useState(systemSettings?.storage?.webdav.baseUrl ?? '');
  const [webdavUsername, setWebdavUsername] = useState(
    systemSettings?.storage?.webdav.username ?? ''
  );
  const [webdavPassword, setWebdavPassword] = useState('');
  const [webdavPrefix, setWebdavPrefix] = useState(
    systemSettings?.storage?.webdav.prefix ?? 'archivium'
  );
  const [generatedKeyBanner, setGeneratedKeyBanner] = useState<string | null>(null);
  const [storageBusy, setStorageBusy] = useState<'test' | 'save' | 'activate' | 'migrate' | 'keygen' | null>(null);
  const [storageTestResult, setStorageTestResult] = useState<StorageTestResult | null>(null);
  const [storageEnvCopied, setStorageEnvCopied] = useState(false);
  const [migrateDirection, setMigrateDirection] = useState<'local_to_remote' | 'remote_to_local'>(
    'local_to_remote'
  );
  const [migrateRemoteDriver, setMigrateRemoteDriver] = useState<'s3' | 'webdav'>('s3');
  const [migrateRemoveSource, setMigrateRemoveSource] = useState(false);
  const [storageMigrationReport, setStorageMigrationReport] =
    useState<StorageMigrationReport | null>(null);

  const envLocks = systemSettings?.envLocks || {};
  const dbEnvLocks = systemSettings?.db?.envLocks;
  const storageStatus: StoragePublicStatus | undefined = systemSettings?.storage;
  const storageEnvLocks = storageStatus?.envLocks;

  useEffect(() => {
    if (systemSettings?.settings) {
      setAiEnabled(systemSettings.settings.ai_enabled);
      setAutoCategorize(systemSettings.settings.ai_auto_categorize);
      setAutoCalendar(systemSettings.settings.ai_auto_calendar);
      setAutoEmbed(systemSettings.settings.ai_auto_embed);
      setOcrFallbackOnEmpty(systemSettings.settings.ai_ocr_fallback ?? true);
      setPreferLlmProvider(
        systemSettings.settings.ai_prefer_llm_provider ??
          systemSettings.settings.ai_prefer_provider ??
          'auto'
      );
      setPreferEmbeddingProvider(
        systemSettings.settings.ai_prefer_embedding_provider ??
          systemSettings.settings.ai_prefer_provider ??
          'auto'
      );
      setAiFallbackOnError(Boolean(systemSettings.settings.ai_fallback_on_error));
      setOpenaiApiBaseUrl(systemSettings.settings.openai_api_base_url ?? '');
      setOpenaiLlmModel(systemSettings.settings.openai_llm_model ?? '');
      setOpenaiEmbeddingModel(systemSettings.settings.openai_embedding_model ?? '');
      setOpenaiContextMaxTokens(
        String(systemSettings.settings.openai_context_max_tokens ?? 32768)
      );
      setOpenaiMaxOutputTokens(
        String(systemSettings.settings.openai_max_output_tokens ?? 4096)
      );
      setOpenaiEmbeddingMaxTokens(
        String(systemSettings.settings.openai_embedding_max_tokens ?? 8192)
      );
      setOllamaApiBaseUrl(systemSettings.settings.ollama_api_base_url ?? '');
      setOllamaLlmModel(systemSettings.settings.ollama_llm_model ?? '');
      setOllamaEmbeddingModel(systemSettings.settings.ollama_embedding_model ?? '');
      setOllamaContextMaxTokens(
        String(systemSettings.settings.ollama_context_max_tokens ?? 8192)
      );
      setOllamaMaxOutputTokens(
        String(systemSettings.settings.ollama_max_output_tokens ?? 2048)
      );
      setOllamaEmbeddingMaxTokens(
        String(systemSettings.settings.ollama_embedding_max_tokens ?? 2048)
      );
      setOcrLanguage(systemSettings.settings.ocr_language || 'deu+eng');
      setAiTruncateStrategy(systemSettings.settings.ai_truncate_strategy ?? 'head_tail');
    }
    if (systemSettings?.db) {
      setMariaHost(systemSettings.db.mariadb.host || '127.0.0.1');
      setMariaPort(String(systemSettings.db.mariadb.port || 3306));
      setMariaUser(systemSettings.db.mariadb.user || 'archivium');
      setMariaDatabase(systemSettings.db.mariadb.database || 'archivium');
      setMariaSsl(Boolean(systemSettings.db.mariadb.ssl));
      setTargetSqliteFilename(systemSettings.db.sqliteFilename || 'archivium.db');
      setConvertDirection(
        systemSettings.db.activeDriver === 'mariadb' ? 'mariadb_to_sqlite' : 'sqlite_to_mariadb'
      );
    }
    if (systemSettings?.emailLedger) {
      setLedgerStats(systemSettings.emailLedger);
      const daysStr = String(systemSettings.emailLedger.retentionDays);
      setLedgerPreset(RETENTION_PRESET_VALUES.has(daysStr) ? daysStr : 'custom');
      if (systemSettings.emailLedger.retentionDays > 0) {
        setLedgerCustomDays(daysStr);
      }
    }
    if (systemSettings?.trash) {
      setTrashStats(systemSettings.trash);
      const trashDaysStr = String(systemSettings.trash.retentionDays);
      setTrashPreset(TRASH_RETENTION_PRESET_VALUES.has(trashDaysStr) ? trashDaysStr : 'custom');
      if (systemSettings.trash.retentionDays > 0) {
        setTrashCustomDays(trashDaysStr);
      }
    }
    if (systemSettings?.storage) {
      setStorageDriver(systemSettings.storage.activeDriver);
      setS3Endpoint(systemSettings.storage.s3.endpoint || '');
      setS3Region(systemSettings.storage.s3.region || 'fsn1');
      setS3Bucket(systemSettings.storage.s3.bucket || '');
      setS3Prefix(systemSettings.storage.s3.prefix ?? 'archivium');
      setS3AccessKeyId(systemSettings.storage.s3.accessKeyId || '');
      setS3ForcePathStyle(Boolean(systemSettings.storage.s3.forcePathStyle));
      setWebdavUrl(systemSettings.storage.webdav.baseUrl || '');
      setWebdavUsername(systemSettings.storage.webdav.username || '');
      setWebdavPrefix(systemSettings.storage.webdav.prefix ?? 'archivium');
      if (systemSettings.storage.activeDriver === 'webdav') {
        setMigrateRemoteDriver('webdav');
      } else if (systemSettings.storage.activeDriver === 's3') {
        setMigrateRemoteDriver('s3');
      }
    }
  }, [systemSettings]);

  async function loadSystemVariables() {
    if (!canManageSettings) return;
    setVarsLoading(true);
    try {
      const res = await apiRequest<{ variables: SystemVariableEntry[] }>('/api/v1/system/variables');
      setSystemVariables(res.variables);
      const nextDrafts: Record<string, string> = {};
      for (const v of res.variables) {
        nextDrafts[v.key] = v.value;
      }
      setVarDrafts(nextDrafts);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Systemvariablen konnten nicht geladen werden.');
    } finally {
      setVarsLoading(false);
    }
  }

  // Local Folder Import state (Admin only)
  const [localImportInspection, setLocalImportInspection] =
    useState<LocalImportInspection | null>(null);
  const [localImportLoading, setLocalImportLoading] = useState(false);
  const [localImportSavingPath, setLocalImportSavingPath] = useState(false);
  const [localImportRunning, setLocalImportRunning] = useState(false);
  const [localImportPathInput, setLocalImportPathInput] = useState('');
  const [localImportOwnerId, setLocalImportOwnerId] = useState<string>('');
  const [localImportRunAi, setLocalImportRunAi] = useState(true);
  const [localImportResult, setLocalImportResult] = useState<LocalImportRunResult | null>(null);

  const activeUsers = users.filter((u) => Boolean(u.is_active));

  useEffect(() => {
    if (!localImportOwnerId && activeUsers.length > 0) {
      setLocalImportOwnerId(String(activeUsers[0].id));
    }
  }, [localImportOwnerId, activeUsers]);

  async function loadLocalImportStatus() {
    if (!canUseLocalImport) return;
    setLocalImportLoading(true);
    try {
      const res = await apiRequest<{ inspection: LocalImportInspection }>(
        '/api/v1/system/local-import/status'
      );
      setLocalImportInspection(res.inspection);
      setLocalImportPathInput(res.inspection.configuredPath);
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'Status des lokalen Import-Ordners konnte nicht geladen werden.'
      );
    } finally {
      setLocalImportLoading(false);
    }
  }

  async function saveLocalImportPath(e: React.FormEvent, overridePath?: string) {
    e.preventDefault();
    if (!canUseLocalImport) return;
    setError(null);
    setFeedback(null);
    setLocalImportSavingPath(true);
    try {
      const nextPath = overridePath !== undefined ? overridePath : localImportPathInput.trim();
      const res = await apiRequest<{ ok: boolean; inspection: LocalImportInspection }>(
        '/api/v1/system/local-import/configure',
        {
          method: 'POST',
          body: JSON.stringify({ path: nextPath }),
        }
      );
      setLocalImportInspection(res.inspection);
      setLocalImportPathInput(res.inspection.configuredPath);
      setLocalImportResult(null);
      setFeedback(
        nextPath
          ? 'Import-Ordner gespeichert und Berechtigungen geprüft.'
          : 'Auf den Standard-Import-Ordner zurückgesetzt und Berechtigungen geprüft.'
      );
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'Import-Ordner konnte nicht gespeichert werden.'
      );
    } finally {
      setLocalImportSavingPath(false);
    }
  }

  async function runLocalImport(e: React.FormEvent) {
    e.preventDefault();
    if (!canUseLocalImport) return;
    setError(null);
    setFeedback(null);
    setLocalImportResult(null);

    const parsedOwnerId = Number(localImportOwnerId);
    if (!Number.isInteger(parsedOwnerId) || parsedOwnerId <= 0) {
      setError('Bitte wählen Sie zuerst einen gültigen Besitzer für die Dokumente aus.');
      return;
    }

    setLocalImportRunning(true);
    try {
      const res = await apiRequest<LocalImportRunResult>('/api/v1/system/local-import/run', {
        method: 'POST',
        body: JSON.stringify({
          ownerId: parsedOwnerId,
          runAi: localImportRunAi,
        }),
      });
      setLocalImportResult(res);
      setLocalImportInspection(res.inspection);
      setFeedback(
        res.importedCount > 0
          ? `${res.importedCount} Dokument(e) für ${res.owner.displayName} importiert und ${res.deletedCount} Quelldatei(en) gelöscht.`
          : 'Keine importierbaren Dateien im Ordner gefunden.'
      );
      onRefreshAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Ordner-Import ist fehlgeschlagen.');
      await loadLocalImportStatus();
    } finally {
      setLocalImportRunning(false);
    }
  }

  useEffect(() => {
    if (section === 'variables' && canManageSettings) {
      void loadSystemVariables();
    }
    if (section === 'local_import' && canUseLocalImport) {
      void loadLocalImportStatus();
    }
  }, [section, canManageSettings, canUseLocalImport]);

  async function loadSecurityData() {
    if (!canManageSettings) return;
    try {
      const ssoRes = await apiRequest<{
        providers: SsoProviderRecord[];
        clientSecretConfigured: boolean;
        supportedAlgorithms?: string[];
        postQuantumAlgorithms?: string[];
      }>('/api/v1/auth/sso/providers');
      setSsoProviders(ssoRes.providers);
      setSsoSecretConfigured(ssoRes.clientSecretConfigured);
      if (ssoRes.supportedAlgorithms?.length) {
        setSsoSupportedAlgorithms(ssoRes.supportedAlgorithms);
      }
      if (ssoRes.postQuantumAlgorithms?.length) {
        setSsoPostQuantumAlgorithms(ssoRes.postQuantumAlgorithms);
      }
    } catch {
      // ignore initial error
    }
  }

  useEffect(() => {
    void loadSecurityData();
  }, [canManageSettings]);

  useEffect(() => {
    const onPullRefresh = () => {
      void loadSecurityData();
      if (section === 'variables' && canManageSettings) {
        void loadSystemVariables();
      }
      if (section === 'local_import' && canUseLocalImport) {
        void loadLocalImportStatus();
      }
    };
    window.addEventListener('archivium:pull-refresh', onPullRefresh);
    return () => window.removeEventListener('archivium:pull-refresh', onPullRefresh);
  }, [section, canManageSettings, canUseLocalImport]);



  async function createSsoProvider(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      await apiRequest('/api/v1/auth/sso/providers', {
        method: 'POST',
        body: JSON.stringify({
          name: ssoName,
          providerType: ssoType,
          issuerUrl: ssoIssuer,
          clientId: ssoClientId,
          clientSecret: ssoClientSecret.trim() || undefined,
          groupClaim: ssoGroupClaim,
          defaultGroupId: ssoDefaultGroupId ? Number(ssoDefaultGroupId) : null,
        }),
      });
      setSsoName('');
      setSsoIssuer('');
      setSsoClientId('');
      setSsoClientSecret('');
      setSsoDefaultGroupId('');
      setFeedback('SSO-Identitätsanbieter gespeichert.');
      await loadSecurityData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'SSO-Anbieter konnte nicht gespeichert werden.');
    }
  }

  async function saveSsoProviderSecret(id: number, clear = false) {
    if (!clear && !editingSsoSecretValue.trim()) return;
    setError(null);
    setFeedback(null);
    setSavingSsoSecretId(id);
    try {
      await apiRequest(`/api/v1/auth/sso/providers/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(
          clear
            ? { clearClientSecret: true }
            : { clientSecret: editingSsoSecretValue.trim() }
        ),
      });
      setEditingSsoSecretId(null);
      setEditingSsoSecretValue('');
      setFeedback(
        clear
          ? 'Gespeichertes SSO-Client-Secret entfernt.'
          : 'SSO-Client-Secret wurde AES-256-GCM verschlüsselt in der Datenbank gespeichert.'
      );
      await loadSecurityData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Client-Secret konnte nicht aktualisiert werden.');
    } finally {
      setSavingSsoSecretId(null);
    }
  }

  async function toggleLocalLogin(nextEnabled: boolean) {
    setError(null);
    setFeedback(null);
    setSavingLocalLogin(true);
    try {
      await apiRequest('/api/v1/system/settings', {
        method: 'PATCH',
        body: JSON.stringify({ auth_local_login_enabled: nextEnabled }),
      });
      setFeedback(
        nextEnabled
          ? 'Lokaler Login (Passwort & Passkeys) wurde wieder aktiviert.'
          : 'Lokaler Login wurde deaktiviert — Anmeldung erfolgt jetzt ausschließlich über SSO. Im Notfall jederzeit über AUTH_LOCAL_LOGIN_ENABLED=true reaktivierbar.'
      );
      await Promise.all([loadSecurityData(), onRefreshAll()]);
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'Status für den lokalen Login konnte nicht geändert werden.'
      );
    } finally {
      setSavingLocalLogin(false);
    }
  }

  async function deleteSsoProvider(id: number) {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/v1/auth/sso/providers/${id}`, { method: 'DELETE' });
      setSsoTestResults((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      await loadSecurityData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'SSO-Anbieter konnte nicht gelöscht werden.');
    }
  }

  async function testSsoProvider(id: number) {
    setError(null);
    setFeedback(null);
    setTestingSsoId(id);
    try {
      const report = await apiRequest<OidcProviderTestReport>(
        `/api/v1/auth/sso/providers/${id}/test`,
        { method: 'POST' }
      );
      setSsoTestResults((prev) => ({ ...prev, [id]: report }));
      setFeedback(
        report.postQuantumReady
          ? `OIDC Discovery & JWKS erfolgreich geprüft (${report.latencyMs} ms) — quantensichere Signatur (${report.postQuantumAlgorithms.join(', ')}) aktiv.`
          : `OIDC Discovery & JWKS erfolgreich geprüft (${report.latencyMs} ms, ${report.jwksKeyCount} Schlüssel gefunden).`
      );
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'OIDC Discovery oder JWKS-Prüfung ist fehlgeschlagen.'
      );
    } finally {
      setTestingSsoId(null);
    }
  }

  async function copySsoCallbackUrl(providerId: number, url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedSsoCallbackId(providerId);
      setTimeout(() => {
        setCopiedSsoCallbackId((cur) => (cur === providerId ? null : cur));
      }, 2000);
    } catch {
      // clipboard fallback ignored
    }
  }

  async function copySsoLogoutUrl(providerId: number, url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedSsoLogoutId(providerId);
      setTimeout(() => {
        setCopiedSsoLogoutId((cur) => (cur === providerId ? null : cur));
      }, 2000);
    } catch {
      // clipboard fallback ignored
    }
  }

  async function saveAiSettings(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      const payload: Record<string, unknown> = {
        ai_enabled: aiEnabled,
        ai_auto_categorize: autoCategorize,
        ai_auto_calendar: autoCalendar,
        ai_auto_embed: autoEmbed,
        ai_ocr_fallback: ocrFallbackOnEmpty,
        ai_prefer_provider: preferLlmProvider,
      };
      if (!envLocks.AI_PREFER_LLM_PROVIDER) payload.ai_prefer_llm_provider = preferLlmProvider;
      if (!envLocks.AI_PREFER_EMBEDDING_PROVIDER)
        payload.ai_prefer_embedding_provider = preferEmbeddingProvider;
      if (!envLocks.AI_FALLBACK_ON_ERROR) payload.ai_fallback_on_error = aiFallbackOnError;
      if (!envLocks.OPENAI_API_BASE_URL) payload.openai_api_base_url = openaiApiBaseUrl.trim();
      if (!envLocks.OPENAI_API_KEY && openaiApiKeyInput.trim()) {
        payload.openai_api_key = openaiApiKeyInput.trim();
      }
      if (!envLocks.OPENAI_LLM_MODEL) payload.openai_llm_model = openaiLlmModel.trim();
      if (!envLocks.OPENAI_EMBEDDING_MODEL)
        payload.openai_embedding_model = openaiEmbeddingModel.trim();
      if (!envLocks.OPENAI_CONTEXT_MAX_TOKENS)
        payload.openai_context_max_tokens = Number(openaiContextMaxTokens);
      if (!envLocks.OPENAI_MAX_OUTPUT_TOKENS)
        payload.openai_max_output_tokens = Number(openaiMaxOutputTokens);
      if (!envLocks.OPENAI_EMBEDDING_MAX_TOKENS)
        payload.openai_embedding_max_tokens = Number(openaiEmbeddingMaxTokens);
      if (!envLocks.OLLAMA_API_BASE_URL) payload.ollama_api_base_url = ollamaApiBaseUrl.trim();
      if (!envLocks.OLLAMA_API_KEY && ollamaApiKeyInput.trim()) {
        payload.ollama_api_key = ollamaApiKeyInput.trim();
      }
      if (!envLocks.OLLAMA_LLM_MODEL) payload.ollama_llm_model = ollamaLlmModel.trim();
      if (!envLocks.OLLAMA_EMBEDDING_MODEL)
        payload.ollama_embedding_model = ollamaEmbeddingModel.trim();
      if (!envLocks.OLLAMA_CONTEXT_MAX_TOKENS)
        payload.ollama_context_max_tokens = Number(ollamaContextMaxTokens);
      if (!envLocks.OLLAMA_MAX_OUTPUT_TOKENS)
        payload.ollama_max_output_tokens = Number(ollamaMaxOutputTokens);
      if (!envLocks.OLLAMA_EMBEDDING_MAX_TOKENS)
        payload.ollama_embedding_max_tokens = Number(ollamaEmbeddingMaxTokens);
      if (!envLocks.OCR_LANGUAGE) payload.ocr_language = ocrLanguage.trim();
      if (!envLocks.AI_TRUNCATE_STRATEGY)
        payload.ai_truncate_strategy = aiTruncateStrategy;

      await apiRequest('/api/v1/system/settings', {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setOpenaiApiKeyInput('');
      setOllamaApiKeyInput('');
      setFeedback('KI- und OCR-Pipeline-Einstellungen gespeichert.');
      onRefreshAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Einstellungen konnten nicht gespeichert werden.');
    }
  }

  async function handleTestAiConnection(provider: 'openai-compatible' | 'ollama') {
    setError(null);
    setFeedback(null);
    setAiTestResult(null);
    setAiTesting(provider);
    try {
      const baseUrl =
        provider === 'ollama' ? ollamaApiBaseUrl.trim() : openaiApiBaseUrl.trim();
      const apiKey =
        provider === 'ollama' ? ollamaApiKeyInput.trim() : openaiApiKeyInput.trim();
      const res = await apiRequest<AiConnectionTestResult>('/api/v1/system/ai/test', {
        method: 'POST',
        body: JSON.stringify({
          provider,
          baseUrl: baseUrl || undefined,
          apiKey: apiKey || undefined,
        }),
      });
      setAiTestResult(res);
      setFeedback(
        `${provider === 'ollama' ? 'Ollama API' : 'OpenAI-kompatible API'} erreichbar (${
          res.latencyMs
        } ms, ${res.models.length} Modelle gefunden).`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'KI-Verbindungstest fehlgeschlagen.');
    } finally {
      setAiTesting(null);
    }
  }

  async function saveSystemVariables(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    setVarsSaving(true);
    try {
      const values: Record<string, string | boolean | number | null> = {};
      for (const entry of systemVariables) {
        if (entry.readOnly || entry.lockedByEnv || entry.inputType === 'server_secret_only') {
          continue;
        }
        const draft = varDrafts[entry.key] ?? '';
        if (entry.inputType === 'runtime_secret' || entry.inputType === 'encrypted_db_secret') {
          if (draft.length > 0) {
            values[entry.key] = draft;
          }
          continue;
        }
        if (entry.inputType === 'boolean') {
          values[entry.key] = draft === 'true';
          continue;
        }
        if (entry.inputType === 'number') {
          values[entry.key] = Number(draft) || Number(entry.defaultValue) || 0;
          continue;
        }
        values[entry.key] = draft;
      }

      const res = await apiRequest<{
        ok: true;
        variables: SystemVariableEntry[];
        skippedEnvLocked: string[];
        dbSwitched: boolean;
      }>('/api/v1/system/variables', {
        method: 'PATCH',
        body: JSON.stringify({ values }),
      });

      setSystemVariables(res.variables);
      const nextDrafts: Record<string, string> = {};
      for (const v of res.variables) {
        nextDrafts[v.key] = v.value;
      }
      setVarDrafts(nextDrafts);
      setFeedback(
        res.dbSwitched
          ? 'Systemvariablen gespeichert und aktive Datenbank entsprechend umgeschaltet.'
          : 'Systemvariablen erfolgreich gespeichert.'
      );
      onRefreshAll();
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'Systemvariablen konnten nicht gespeichert werden.'
      );
    } finally {
      setVarsSaving(false);
    }
  }

  function buildMariaDbPayload() {
    return {
      host: mariaHost.trim(),
      port: Number(mariaPort) || 3306,
      user: mariaUser.trim(),
      database: mariaDatabase.trim(),
      ssl: mariaSsl,
    };
  }

  async function handleTestMariaDb() {
    setError(null);
    setFeedback(null);
    setMariaTestResult(null);
    setDbBusy('test');
    try {
      const res = await apiRequest<MariaDbTestResult>('/api/v1/system/database/test', {
        method: 'POST',
        body: JSON.stringify({
          ...buildMariaDbPayload(),
          ...(mariaPassword ? { password: mariaPassword } : {}),
        }),
      });
      setMariaTestResult(res);
      setFeedback(
        `MariaDB erreichbar (${res.version}, ${res.latencyMs} ms). ${
          res.databaseExists
            ? `Datenbank vorhanden (${res.existingTables.length} Tabellen).`
            : 'Datenbank wird beim Umschalten oder Konvertieren automatisch angelegt.'
        }`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'MariaDB-Verbindungstest fehlgeschlagen.');
    } finally {
      setDbBusy(null);
    }
  }

  async function handleSaveMariaDbConfig(e: React.FormEvent, switchNow = false) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    setDbBusy(switchNow ? 'switch' : 'save');
    try {
      await apiRequest<{ ok: true; db: DatabasePublicStatus }>(
        '/api/v1/system/database/configure',
        {
          method: 'POST',
          body: JSON.stringify({
            ...buildMariaDbPayload(),
            ...(mariaPassword ? { password: mariaPassword } : {}),
            switchNow,
          }),
        }
      );
      setFeedback(
        switchNow
          ? 'MariaDB-Konfiguration gespeichert und sofort als aktive Datenbank umgeschaltet.'
          : 'MariaDB-Verbindungsprofil gespeichert (Passwort wird ausschließlich im Arbeitsspeicher gehalten).'
      );
      onRefreshAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'MariaDB-Konfiguration fehlgeschlagen.');
    } finally {
      setDbBusy(null);
    }
  }

  async function handleSwitchDriver(driver: 'sqlite' | 'mariadb') {
    setError(null);
    setFeedback(null);
    setDbBusy('switch');
    try {
      const mariaPayload =
        driver === 'mariadb' && mariaHost.trim() && mariaUser.trim()
          ? buildMariaDbPayload()
          : undefined;
      await apiRequest<{ ok: true; db: DatabasePublicStatus }>('/api/v1/system/database/switch', {
        method: 'POST',
        body: JSON.stringify({
          driver,
          sqliteFilename: targetSqliteFilename.trim() || undefined,
          ...(mariaPayload ? { mariadb: mariaPayload } : {}),
          ...(driver === 'mariadb' && mariaPassword ? { mariadbPassword: mariaPassword } : {}),
        }),
      });
      setFeedback(
        driver === 'mariadb'
          ? 'Aktiv auf MariaDB umgeschaltet.'
          : 'Aktiv auf lokale SQLite-Datenbank umgeschaltet.'
      );
      onRefreshAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Datenbank-Wechsel fehlgeschlagen.');
    } finally {
      setDbBusy(null);
    }
  }

  async function handleConvertDatabase(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    setConversionReport(null);
    setDbBusy('convert');
    try {
      const res = await apiRequest<{ ok: true; report: DatabaseConversionReport }>(
        '/api/v1/system/database/convert',
        {
          method: 'POST',
          body: JSON.stringify({
            direction: convertDirection,
            mariadb: buildMariaDbPayload(),
            ...(mariaPassword ? { mariadbPassword: mariaPassword } : {}),
            sqliteFilename: targetSqliteFilename.trim() || undefined,
            truncateTarget,
            switchAfterConvert,
          }),
        }
      );
      setConversionReport(res.report);
      const dirLabel =
        res.report.direction === 'sqlite_to_mariadb'
          ? 'SQLite → MariaDB'
          : 'MariaDB → SQLite';
      setFeedback(
        `Konvertierung (${dirLabel}) abgeschlossen: ${res.report.totalRowsMigrated} Datensätze in ${res.report.durationMs} ms übertragen.${
          res.report.switchedDriver ? ' Aktiver Treiber wurde umgeschaltet.' : ''
        }`
      );
      onRefreshAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Datenbank-Konvertierung fehlgeschlagen.');
    } finally {
      setDbBusy(null);
    }
  }

  async function handleCopyEnvSnippet() {
    const snippet = [
      `DB_DRIVER=mariadb`,
      `MARIADB_HOST=${mariaHost.trim() || '127.0.0.1'}`,
      `MARIADB_PORT=${Number(mariaPort) || 3306}`,
      `MARIADB_USER=${mariaUser.trim() || 'archivium'}`,
      `MARIADB_PASSWORD=<sicheres-passwort>`,
      `MARIADB_DATABASE=${mariaDatabase.trim() || 'archivium'}`,
      ...(mariaSsl ? ['MARIADB_SSL=true'] : []),
    ].join('\n');
    try {
      await navigator.clipboard.writeText(snippet);
      setEnvCopied(true);
      setTimeout(() => setEnvCopied(false), 2000);
    } catch {
      setError('Konnte .env-Vorlage nicht in die Zwischenablage kopieren.');
    }
  }

  async function handleDownloadExport(url: string, filename: string) {
    setError(null);
    try {
      await downloadAuthenticatedFile(url, filename);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Download fehlgeschlagen.');
    }
  }

  function formatRetentionLabel(days: number): string {
    if (days <= 0) return 'Für immer (unbegrenzt)';
    if (days === 90) return '90 Tage (3 Monate)';
    if (days === 180) return '180 Tage (6 Monate)';
    if (days === 365) return '1 Jahr (365 Tage)';
    if (days === 730) return '2 Jahre (730 Tage)';
    if (days === 1095) return '3 Jahre (1.095 Tage)';
    if (days === 1825) return '5 Jahre (1.825 Tage)';
    if (days === 3650) return '10 Jahre (3.650 Tage)';
    return `${days.toLocaleString('de-DE')} Tage`;
  }

  function formatTimestampDe(ts: string | null | undefined): string {
    if (!ts) return 'Noch keine Einträge';
    const iso = ts.includes('T') ? ts : ts.replace(' ', 'T') + 'Z';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return ts;
    return d.toLocaleDateString('de-DE', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  }

  async function handleSaveEmailLedgerRetention(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    setLastPurgeResult(null);

    const parsedDays =
      ledgerPreset === 'custom' ? Number(ledgerCustomDays.trim()) : Number(ledgerPreset);
    if (!Number.isInteger(parsedDays) || (parsedDays !== 0 && (parsedDays < 7 || parsedDays > 36500))) {
      setError('Bitte 0 (für immer) oder eine ganze Zahl zwischen 7 und 36.500 Tagen angeben.');
      return;
    }

    setLedgerBusy('save');
    try {
      const res = await apiRequest<{
        ok: boolean;
        emailLedger?: EmailLedgerStats;
        skippedEnvLocked?: string[];
      }>('/api/v1/system/settings', {
        method: 'PATCH',
        body: JSON.stringify({ email_ledger_retention_days: parsedDays }),
      });
      if (res.emailLedger) {
        setLedgerStats(res.emailLedger);
      }
      if (res.skippedEnvLocked && res.skippedEnvLocked.includes('EMAIL_LEDGER_RETENTION_DAYS')) {
        setFeedback(
          'Speicherfrist ist über die Server-Umgebungsvariable EMAIL_LEDGER_RETENTION_DAYS schreibgeschützt.'
        );
      } else {
        setFeedback(
          `E-Mail-Merkliste Speicherfrist gespeichert: ${formatRetentionLabel(parsedDays)}.`
        );
      }
      onRefreshAll();
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'Speicherfrist konnte nicht gespeichert werden.'
      );
    } finally {
      setLedgerBusy(null);
    }
  }

  async function handlePurgeEmailLedger() {
    setError(null);
    setFeedback(null);
    setLedgerBusy('purge');
    try {
      const res = await apiRequest<{
        ok: boolean;
        result: EmailLedgerPurgeResult;
        emailLedger: EmailLedgerStats;
      }>('/api/v1/system/email-ledger/purge', {
        method: 'POST',
      });
      setLedgerStats(res.emailLedger);
      setLastPurgeResult(res.result);
      const totalRemoved = res.result.deletedProcessed + res.result.deletedLogs;
      if (res.result.retentionDays === 0) {
        setFeedback('Speicherfrist steht auf „Für immer“ — es wurden keine Einträge entfernt.');
      } else if (totalRemoved === 0) {
        setFeedback(
          `Bereinigung abgeschlossen: Keine Einträge älter als ${formatRetentionLabel(res.result.retentionDays)} gefunden.`
        );
      } else {
        setFeedback(
          `Bereinigung abgeschlossen: ${res.result.deletedProcessed} gemerkte E-Mail(s) und ${res.result.deletedLogs} Protokolleinträge entfernt.`
        );
      }
      onRefreshAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Bereinigung fehlgeschlagen.');
    } finally {
      setLedgerBusy(null);
    }
  }

  function formatTrashRetentionLabel(days: number): string {
    if (days === 0) return 'Niemals automatisch löschen';
    if (days === 1) return '1 Tag';
    if (days === 7) return '7 Tage (1 Woche)';
    if (days === 14) return '14 Tage (2 Wochen)';
    if (days === 30) return '30 Tage (1 Monat)';
    if (days === 60) return '60 Tage (2 Monate)';
    if (days === 90) return '90 Tage (3 Monate)';
    if (days === 180) return '180 Tage (6 Monate)';
    if (days === 365) return '1 Jahr (365 Tage)';
    return `${days.toLocaleString('de-DE')} Tage`;
  }

  async function handleSaveTrashRetention(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    setLastTrashPurgeResult(null);

    const parsedDays =
      trashPreset === 'custom' ? Number(trashCustomDays.trim()) : Number(trashPreset);
    if (!Number.isInteger(parsedDays) || (parsedDays !== 0 && (parsedDays < 1 || parsedDays > 3650))) {
      setError(
        'Bitte 0 (niemals automatisch löschen) oder eine ganze Zahl zwischen 1 und 3.650 Tagen angeben.'
      );
      return;
    }

    setTrashBusy('save');
    try {
      const res = await apiRequest<{
        ok: boolean;
        trash?: TrashStats;
        skippedEnvLocked?: string[];
      }>('/api/v1/system/settings', {
        method: 'PATCH',
        body: JSON.stringify({ trash_retention_days: parsedDays }),
      });
      if (res.trash) {
        setTrashStats(res.trash);
      }
      if (res.skippedEnvLocked && res.skippedEnvLocked.includes('TRASH_RETENTION_DAYS')) {
        setFeedback(
          'Die Papierkorb-Aufbewahrungsdauer ist über die Server-Umgebungsvariable TRASH_RETENTION_DAYS schreibgeschützt.'
        );
      } else {
        setFeedback(
          `Papierkorb-Aufbewahrungsdauer gespeichert: ${formatTrashRetentionLabel(parsedDays)}.`
        );
      }
      onRefreshAll();
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'Papierkorb-Aufbewahrungsdauer konnte nicht gespeichert werden.'
      );
    } finally {
      setTrashBusy(null);
    }
  }

  async function handlePurgeExpiredTrash() {
    setError(null);
    setFeedback(null);
    setTrashBusy('purge');
    try {
      const res = await apiRequest<{
        ok: boolean;
        result: TrashPurgeResult;
        trash: TrashStats;
      }>('/api/v1/system/trash/purge', {
        method: 'POST',
      });
      setTrashStats(res.trash);
      setLastTrashPurgeResult(res.result);
      if (res.result.retentionDays === 0) {
        setFeedback(
          'Aufbewahrungsdauer steht auf „Niemals automatisch löschen“ — es wurden keine Dokumente entfernt.'
        );
      } else if (res.result.deletedCount === 0) {
        setFeedback(
          `Bereinigung abgeschlossen: Keine gelöschten Dokumente älter als ${formatTrashRetentionLabel(res.result.retentionDays)} gefunden.`
        );
      } else {
        setFeedback(
          `Papierkorb bereinigt: ${res.result.deletedCount} abgelaufene(s) Dokument(e) endgültig entfernt (${formatBytes(res.result.freedBytes)} freigegeben).`
        );
      }
      onRefreshAll();
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'Papierkorb-Bereinigung fehlgeschlagen.'
      );
    } finally {
      setTrashBusy(null);
    }
  }

  function applyS3Preset(preset: 'fsn1' | 'nbg1' | 'hel1' | 'minio') {
    setStorageTestResult(null);
    if (preset === 'fsn1') {
      setS3Endpoint('https://fsn1.your-objectstorage.com');
      setS3Region('fsn1');
      setS3ForcePathStyle(true);
    } else if (preset === 'nbg1') {
      setS3Endpoint('https://nbg1.your-objectstorage.com');
      setS3Region('nbg1');
      setS3ForcePathStyle(true);
    } else if (preset === 'hel1') {
      setS3Endpoint('https://hel1.your-objectstorage.com');
      setS3Region('hel1');
      setS3ForcePathStyle(true);
    } else {
      setS3Endpoint('https://minio.beispiel.de');
      setS3Region('us-east-1');
      setS3ForcePathStyle(true);
    }
  }

  async function handleGenerateEncryptionKey() {
    setError(null);
    setStorageBusy('keygen');
    try {
      const res = await apiRequest<{ keyHex: string }>('/api/v1/system/storage/generate-key', {
        method: 'POST',
      });
      setGeneratedKeyBanner(res.keyHex);
      setFeedback(
        'Neuer 256-Bit-Schlüssel erzeugt — bitte als STORAGE_ENCRYPTION_KEY in Ihrer .env / Docker-Konfiguration eintragen und Archivium neu starten.'
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Schlüssel konnte nicht erzeugt werden.');
    } finally {
      setStorageBusy(null);
    }
  }

  function buildStoragePayload(verifyBeforeActivate = false) {
    return {
      driver: storageDriver,
      s3: {
        endpoint: s3Endpoint.trim(),
        region: s3Region.trim() || 'fsn1',
        bucket: s3Bucket.trim(),
        prefix: s3Prefix.trim(),
        accessKeyId: s3AccessKeyId.trim(),
        forcePathStyle: s3ForcePathStyle,
      },
      s3SecretKey: s3SecretKey || undefined,
      webdav: {
        baseUrl: webdavUrl.trim(),
        username: webdavUsername.trim(),
        prefix: webdavPrefix.trim(),
      },
      webdavPassword: webdavPassword || undefined,
      verifyBeforeActivate,
    };
  }

  async function handleTestStorage() {
    setError(null);
    setFeedback(null);
    setStorageTestResult(null);
    setStorageBusy('test');
    try {
      const res = await apiRequest<StorageTestResult>('/api/v1/system/storage/test', {
        method: 'POST',
        body: JSON.stringify(buildStoragePayload(false)),
      });
      setStorageTestResult(res);
      setFeedback(res.details);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Speicher-Verbindungstest fehlgeschlagen.');
    } finally {
      setStorageBusy(null);
    }
  }

  async function handleSaveStorage(e: React.FormEvent, verifyBeforeActivate = false) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    setStorageBusy(verifyBeforeActivate ? 'activate' : 'save');
    try {
      const res = await apiRequest<{ ok: boolean; storage: StoragePublicStatus }>(
        '/api/v1/system/storage/configure',
        {
          method: 'POST',
          body: JSON.stringify(buildStoragePayload(verifyBeforeActivate)),
        }
      );
      setS3SecretKey('');
      setWebdavPassword('');
      const driverLabel =
        res.storage.activeDriver === 's3'
          ? 'S3 / Hetzner / MinIO (AES-256-GCM)'
          : res.storage.activeDriver === 'webdav'
            ? 'WebDAV (AES-256-GCM)'
            : 'Lokale Festplatte';
      setFeedback(
        verifyBeforeActivate
          ? `Verbindung & AES-256-Verschlüsselung geprüft — aktiver Speicher jetzt: ${driverLabel}.`
          : `Speicher-Konfiguration gespeichert (aktiv: ${driverLabel}).`
      );
      onRefreshAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Speicher-Konfiguration fehlgeschlagen.');
    } finally {
      setStorageBusy(null);
    }
  }

  async function handleMigrateStorage(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    setStorageMigrationReport(null);
    setStorageBusy('migrate');
    try {
      const res = await apiRequest<{
        ok: boolean;
        report: StorageMigrationReport;
        storage: StoragePublicStatus;
      }>('/api/v1/system/storage/migrate', {
        method: 'POST',
        body: JSON.stringify({
          direction: migrateDirection,
          remoteDriver: migrateRemoteDriver,
          removeSourceAfterVerify: migrateRemoveSource,
        }),
      });
      setStorageMigrationReport(res.report);
      setFeedback(
        `Migration abgeschlossen: ${res.report.migratedFiles} Datei(en) übertragen, ${res.report.skippedExisting} bereits vorhanden, ${res.report.failedFiles} Fehler.`
      );
      onRefreshAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Dateimigration fehlgeschlagen.');
    } finally {
      setStorageBusy(null);
    }
  }

  function buildStorageEnvSnippet(): string {
    const keyLine = `STORAGE_ENCRYPTION_KEY=${generatedKeyBanner || '<64-zeichen-aes256-hex-schluessel>'}`;
    if (storageDriver === 'webdav') {
      return [
        `STORAGE_DRIVER=webdav`,
        keyLine,
        `STORAGE_WEBDAV_URL=${webdavUrl.trim() || 'https://cloud.beispiel.de/remote.php/dav/files/benutzer'}`,
        `STORAGE_WEBDAV_USERNAME=${webdavUsername.trim() || 'archivium'}`,
        `STORAGE_WEBDAV_PASSWORD=<app-passwort>`,
        `STORAGE_WEBDAV_PREFIX=${webdavPrefix.trim() || 'archivium'}`,
      ].join('\n');
    }
    return [
      `STORAGE_DRIVER=s3`,
      keyLine,
      `STORAGE_S3_ENDPOINT=${s3Endpoint.trim() || 'https://fsn1.your-objectstorage.com'}`,
      `STORAGE_S3_REGION=${s3Region.trim() || 'fsn1'}`,
      `STORAGE_S3_BUCKET=${s3Bucket.trim() || 'mein-archivium-bucket'}`,
      `STORAGE_S3_PREFIX=${s3Prefix.trim() || 'archivium'}`,
      `STORAGE_S3_ACCESS_KEY=${s3AccessKeyId.trim() || '<access-key>'}`,
      `STORAGE_S3_SECRET_KEY=<secret-access-key>`,
      `STORAGE_S3_FORCE_PATH_STYLE=${s3ForcePathStyle ? 'true' : 'false'}`,
    ].join('\n');
  }

  async function handleCopyStorageEnvSnippet() {
    try {
      await navigator.clipboard.writeText(buildStorageEnvSnippet());
      setStorageEnvCopied(true);
      setTimeout(() => setStorageEnvCopied(false), 2000);
    } catch {
      setError('Konnte .env-Vorlage nicht in die Zwischenablage kopieren.');
    }
  }

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg w-fit">
        {availableSections.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            onClick={() => {
              setSection(key);
              setError(null);
              setFeedback(null);
            }}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              section === key
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      )}
      {feedback && (
        <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-sm text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
          <Check className="w-4 h-4 shrink-0" />
          {feedback}
        </div>
      )}

      {section === 'sso' && canManageSettings && (
        <div className="space-y-6">
          {(() => {
            const localLogin = systemSettings?.localLogin;
            const localEnabled = localLogin ? localLogin.enabled : true;
            const lockedByEnv = localLogin?.lockedByEnv ?? false;
            const emergencyEnvOverride = localLogin?.emergencyEnvOverride ?? false;
            const activeSsoCount = ssoProviders.filter((p) => p.enabled).length;
            const disableBlockedByMissingSso = localEnabled && activeSsoCount === 0;

            return (
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1 max-w-2xl">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                      <Lock className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                      Lokale Anmeldung (Benutzername, Passwort &amp; Passkeys)
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Schalten Sie den lokalen Login ab, um die Anmeldung vollständig auf Ihre
                      konfigurierten SSO-Anbieter zu beschränken. Persönliche API-Keys und bestehende
                      Sitzungen bleiben unberührt.
                    </p>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <span
                      className={`text-xs font-medium ${
                        localEnabled
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {localEnabled ? 'Aktiv' : 'Deaktiviert (Nur SSO)'}
                    </span>
                    <button
                      type="button"
                      disabled={savingLocalLogin || lockedByEnv || disableBlockedByMissingSso}
                      onClick={() => void toggleLocalLogin(!localEnabled)}
                      className={`px-3.5 py-2 text-xs font-medium rounded-lg transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                        localEnabled
                          ? 'text-red-700 dark:text-red-300 border border-red-300 dark:border-red-800 hover:bg-red-50 dark:hover:bg-red-950/40'
                          : 'text-white bg-teal-700 hover:bg-teal-800'
                      }`}
                    >
                      {savingLocalLogin
                        ? 'Speichere…'
                        : localEnabled
                          ? 'Lokalen Login ausschalten'
                          : 'Lokalen Login wieder einschalten'}
                    </button>
                  </div>
                </div>

                {emergencyEnvOverride && (
                  <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-300">
                    <strong>Notfall-Override aktiv:</strong> In der Datenbank ist der lokale Login
                    deaktiviert, wird aber aktuell durch{' '}
                    <code className="font-mono">AUTH_LOCAL_LOGIN_ENABLED=true</code> in der
                    Server-Umgebung erzwungen. Entfernen Sie die Variable aus der ENV nach der
                    Notfallwartung, um wieder den DB-Status zu verwenden.
                  </div>
                )}

                {lockedByEnv && !emergencyEnvOverride && (
                  <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400">
                    Gesperrt durch Server-Umgebungsvariable{' '}
                    <code className="font-mono">
                      AUTH_LOCAL_LOGIN_ENABLED={localEnabled ? 'true' : 'false'}
                    </code>
                    . Entfernen Sie die Variable aus <code className="font-mono">.env</code> / Docker,
                    um den Schalter wieder über das Webinterface zu steuern.
                  </div>
                )}

                {disableBlockedByMissingSso && !lockedByEnv && (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Zum Deaktivieren des lokalen Logins muss mindestens ein aktiver SSO-Anbieter
                    eingerichtet sein (Schutz vor Aussperrung).
                  </p>
                )}

                <div className="rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 p-3 text-xs text-slate-600 dark:text-slate-400">
                  <strong className="text-slate-800 dark:text-slate-200">Notfall-Wiederherstellung:</strong>{' '}
                  Sollte Ihr SSO-Anbieter einmal nicht erreichbar sein, setzen Sie in Ihrer{' '}
                  <code className="font-mono">.env</code> oder{' '}
                  <code className="font-mono">docker-compose.yml</code> einfach{' '}
                  <code className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                    AUTH_LOCAL_LOGIN_ENABLED=true
                  </code>{' '}
                  und starten den Container neu — die Umgebungsvariable übersteuert die
                  Datenbankeinstellung immer.
                </div>
              </div>
            );
          })()}

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Globe className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                  Single Sign-On (OpenID Connect / OAuth2 / SAML)
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Verbinden Sie <strong>Pocket ID</strong>, Authentik, Keycloak, Microsoft Entra ID
                  oder Google Workspace. Unterstützt OIDC Discovery, PKCE (<code className="font-mono">S256</code>)
                  und kryptografische ID-Token-Prüfung inklusive quantensicherer{' '}
                  <code className="font-mono">ML-DSA-65</code>- &amp;{' '}
                  <code className="font-mono">ML-DSA-87</code>-Signaturen (NIST FIPS 204 / RFC 9864).
                  Das optionale Client-Secret kann pro Anbieter AES-256-GCM verschlüsselt in der
                  Datenbank gespeichert oder global über{' '}
                  <code className="font-mono">SSO_CLIENT_SECRET</code> eingebunden werden (bei Pocket ID
                  Public-Clients mit PKCE nicht zwingend nötig).
                </p>
              </div>
              <span
                className={`text-xs font-medium shrink-0 ${
                  ssoSecretConfigured ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {ssoSecretConfigured
                  ? 'Globales SSO_CLIENT_SECRET aktiv'
                  : 'Kein globales Secret (pro Anbieter oder PKCE)'}
              </span>
            </div>

            <div className="rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 p-3.5 grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              <div>
                <p className="font-medium text-teal-800 dark:text-teal-300 flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                  Quantensichere Signaturalgorithmen (FIPS 204 / Pocket ID)
                </p>
                <p className="font-mono text-[11px] text-slate-700 dark:text-slate-300 mt-1">
                  {ssoPostQuantumAlgorithms.join(' · ')} (JWK kty: AKP)
                </p>
              </div>
              <div>
                <p className="font-medium text-slate-700 dark:text-slate-300">
                  Klassische OIDC-Signaturalgorithmen
                </p>
                <p className="font-mono text-[11px] text-slate-600 dark:text-slate-400 mt-1">
                  {ssoSupportedAlgorithms
                    .filter((alg) => !ssoPostQuantumAlgorithms.includes(alg))
                    .join(' · ')}
                </p>
              </div>
            </div>

            {ssoProviders.length === 0 ? (
              <p className="text-xs text-slate-500 py-3 border-t border-slate-200 dark:border-slate-800">
                Bisher kein SSO-Anbieter eingerichtet.
              </p>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800 border-t border-slate-200 dark:border-slate-800">
                {ssoProviders.map((p) => {
                  const baseOrigin =
                    (systemSettings?.settings?.app_url || '').replace(/\/+$/, '') ||
                    window.location.origin;
                  const callbackUrl = `${baseOrigin}/api/v1/auth/sso/${p.id}/callback`;
                  const logoutCallbackUrl = `${baseOrigin}/`;
                  const report = ssoTestResults[p.id];
                  const isTesting = testingSsoId === p.id;

                  return (
                    <div key={p.id} className="py-4 space-y-3">
                      <div className="flex flex-wrap items-start justify-between gap-4">
                        <div className="min-w-0 space-y-1">
                          <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                            {p.name}{' '}
                            <span className="text-xs font-mono text-slate-500">
                              ({p.provider_type.toUpperCase()})
                            </span>
                          </p>
                          <p className="text-xs text-slate-500 font-mono break-all">
                            {p.issuer_url} · Client-ID: {p.client_id} · Gruppen-Claim: {p.group_claim}
                            {p.default_group_id
                              ? ` · Standardgruppe: ${
                                  groups.find((g) => g.id === p.default_group_id)?.name ||
                                  `#${p.default_group_id}`
                                }`
                              : ''}
                          </p>
                          <div className="flex flex-wrap items-center gap-2 pt-0.5">
                            <span className="text-[11px] text-slate-500 dark:text-slate-400">
                              Callback-URL (Redirect URI):
                            </span>
                            <code className="text-[11px] font-mono text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800/80 px-1.5 py-0.5 rounded break-all">
                              {callbackUrl}
                            </code>
                            <button
                              type="button"
                              onClick={() => void copySsoCallbackUrl(p.id, callbackUrl)}
                              className="text-[11px] text-teal-700 dark:text-teal-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
                            >
                              {copiedSsoCallbackId === p.id ? (
                                <>
                                  <Check className="w-3 h-3" />
                                  Kopiert
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3 h-3" />
                                  Kopieren
                                </>
                              )}
                            </button>
                          </div>
                          {p.provider_type === 'oidc' && (
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                Logout-Callback-URL (z. B. Pocket ID):
                              </span>
                              <code className="text-[11px] font-mono text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800/80 px-1.5 py-0.5 rounded break-all">
                                {logoutCallbackUrl}
                              </code>
                              <button
                                type="button"
                                onClick={() => void copySsoLogoutUrl(p.id, logoutCallbackUrl)}
                                className="text-[11px] text-teal-700 dark:text-teal-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
                              >
                                {copiedSsoLogoutId === p.id ? (
                                  <>
                                    <Check className="w-3 h-3" />
                                    Kopiert
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3 h-3" />
                                    Kopieren
                                  </>
                                )}
                              </button>
                            </div>
                          )}
                          <p
                            className={`text-[11px] inline-flex items-center gap-1 ${
                              p.client_secret_decryption_unavailable
                                ? 'text-amber-700 dark:text-amber-400 font-medium'
                                : p.has_client_secret
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            <KeyRound className="w-3 h-3 shrink-0" />
                            {p.client_secret_decryption_unavailable
                              ? 'Gespeichertes Client-Secret nicht entschlüsselbar — bitte neu speichern'
                              : p.client_secret_stored_in_db
                                ? 'Client-Secret AES-256-GCM verschlüsselt in DB gespeichert'
                                : p.client_secret_from_env
                                  ? 'Nutzt globales SSO_CLIENT_SECRET (ENV)'
                                  : p.has_client_secret
                                    ? 'Nutzt globales Client-Secret (DB)'
                                    : 'Kein Client-Secret (PKCE Public-Client)'}
                          </p>
                        </div>

                        {canManageSettings && (
                          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                            {p.provider_type === 'oidc' && (
                              <button
                                type="button"
                                disabled={isTesting}
                                onClick={() => void testSsoProvider(p.id)}
                                className="px-3 py-1.5 text-xs font-medium text-teal-800 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-800 hover:bg-teal-100 dark:hover:bg-teal-900/50 rounded-lg inline-flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
                              >
                                <RefreshCw className={`w-3.5 h-3.5 ${isTesting ? 'animate-spin' : ''}`} />
                                {isTesting ? 'Prüfe…' : 'Discovery & ML-DSA testen'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setEditingSsoSecretId((cur) => (cur === p.id ? null : p.id));
                                setEditingSsoSecretValue('');
                              }}
                              className="px-2.5 py-1.5 text-xs text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                            >
                              <KeyRound className="w-3.5 h-3.5" />
                              Secret
                            </button>
                            <button
                              type="button"
                              onClick={() => void deleteSsoProvider(p.id)}
                              className="text-xs text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                            >
                              Entfernen
                            </button>
                          </div>
                        )}
                      </div>

                      {editingSsoSecretId === p.id && canManageSettings && (
                        <div className="flex flex-wrap items-center gap-2 p-3 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
                          <input
                            type="password"
                            autoComplete="new-password"
                            value={editingSsoSecretValue}
                            onChange={(e) => setEditingSsoSecretValue(e.target.value)}
                            placeholder="Neues OIDC Client-Secret (AES-256 verschlüsselt)"
                            className="flex-1 min-w-[200px] px-3 py-1.5 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md"
                          />
                          <button
                            type="button"
                            disabled={!editingSsoSecretValue.trim() || savingSsoSecretId === p.id}
                            onClick={() => void saveSsoProviderSecret(p.id, false)}
                            className="px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md cursor-pointer disabled:opacity-50"
                          >
                            {savingSsoSecretId === p.id ? 'Speichere…' : 'Verschlüsselt speichern'}
                          </button>
                          {p.client_secret_stored_in_db && (
                            <button
                              type="button"
                              disabled={savingSsoSecretId === p.id}
                              onClick={() => void saveSsoProviderSecret(p.id, true)}
                              className="px-2.5 py-1.5 text-xs text-red-600 dark:text-red-400 border border-red-200 dark:border-red-900 hover:bg-red-50 dark:hover:bg-red-950/30 rounded-md cursor-pointer disabled:opacity-50"
                            >
                              Secret entfernen
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setEditingSsoSecretId(null);
                              setEditingSsoSecretValue('');
                            }}
                            className="px-2 py-1.5 text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                          >
                            Abbrechen
                          </button>
                        </div>
                      )}

                      {report && (
                        <div className="rounded-lg bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 p-3.5 space-y-2.5 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-medium text-slate-900 dark:text-slate-100">
                              OIDC Discovery &amp; JWKS geprüft ({report.latencyMs} ms ·{' '}
                              {report.jwksKeyCount} Signaturschlüssel)
                            </span>
                            <span
                              className={`font-medium ${
                                report.postQuantumReady
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-slate-600 dark:text-slate-400'
                              }`}
                            >
                              {report.postQuantumReady
                                ? `Quantensicher aktiv: ${report.postQuantumAlgorithms.join(', ')}`
                                : 'Klassische OIDC-Signaturen aktiv'}
                            </span>
                          </div>

                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px] text-slate-600 dark:text-slate-400">
                            <p className="font-mono break-all">
                              <span className="font-sans text-slate-500">Kompatible Algorithmen: </span>
                              {report.compatibleAlgorithms.length > 0
                                ? report.compatibleAlgorithms.join(', ')
                                : 'Keine kompatiblen Algorithmen gemeldet'}
                            </p>
                            <p className="font-mono">
                              <span className="font-sans text-slate-500">PKCE S256: </span>
                              {report.pkceS256Supported ? 'unterstützt' : 'nicht angegeben'}
                            </p>
                            <p className="font-mono md:col-span-2 break-all">
                              <span className="font-sans text-slate-500">SSO-Abmeldung (end_session_endpoint): </span>
                              {report.endSessionEndpoint ? report.endSessionEndpoint : 'nicht vom Anbieter gemeldet'}
                            </p>
                          </div>

                          {report.jwksKeys.length > 0 && (
                            <div className="border-t border-slate-200 dark:border-slate-800 pt-2 space-y-1">
                              <p className="text-[11px] font-medium text-slate-700 dark:text-slate-300">
                                Gefundene JWKS-Schlüssel:
                              </p>
                              <div className="flex flex-wrap gap-2">
                                {report.jwksKeys.map((k, idx) => (
                                  <span
                                    key={`${k.kid || 'nokid'}-${idx}`}
                                    className={`font-mono text-[11px] px-2 py-0.5 rounded border ${
                                      k.postQuantum
                                        ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
                                        : k.supported
                                          ? 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                                          : 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300'
                                    }`}
                                  >
                                    {k.alg || k.kty} ({k.kty}
                                    {k.kid ? ` · ${k.kid}` : ''})
                                    {k.postQuantum ? ' · PQC' : ''}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {canManageSettings && (
            <form
              onSubmit={createSsoProvider}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
            >
              <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                SSO-Anbieter hinzufügen
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                    Anzeigename
                  </label>
                  <input
                    type="text"
                    required
                    value={ssoName}
                    onChange={(e) => setSsoName(e.target.value)}
                    placeholder="z.B. Pocket ID oder Firmen-Keycloak"
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                    Protokoll
                  </label>
                  <select
                    value={ssoType}
                    onChange={(e) => setSsoType(e.target.value as 'oidc' | 'saml')}
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  >
                    <option value="oidc">OpenID Connect (OIDC — inkl. Pocket ID ML-DSA-65/87)</option>
                    <option value="saml">SAML 2.0</option>
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                    Issuer-URL (https://…)
                  </label>
                  <input
                    type="url"
                    required
                    value={ssoIssuer}
                    onChange={(e) => setSsoIssuer(e.target.value)}
                    placeholder="https://id.beispiel.de oder https://auth.beispiel.de/realms/archivium"
                    className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                    Client-ID
                  </label>
                  <input
                    type="text"
                    required
                    value={ssoClientId}
                    onChange={(e) => setSsoClientId(e.target.value)}
                    placeholder="archivium-web"
                    className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                    Client-Secret (optional, AES-256 verschlüsselt)
                  </label>
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={ssoClientSecret}
                    onChange={(e) => setSsoClientSecret(e.target.value)}
                    placeholder="Optional (bei PKCE Public-Client leer lassen)"
                    className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                    Gruppen-Claim
                  </label>
                  <input
                    type="text"
                    value={ssoGroupClaim}
                    onChange={(e) => setSsoGroupClaim(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                    Standardgruppe (optional)
                  </label>
                  <select
                    value={ssoDefaultGroupId}
                    onChange={(e) => setSsoDefaultGroupId(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  >
                    <option value="">Keine Standardgruppe</option>
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  className="px-4 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg cursor-pointer"
                >
                  SSO-Anbieter speichern
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {section === 'ai' && canEditAi && (() => {
        const calcInputChars = (ctxRaw: string, outRaw: string, defCtx: number, defOut: number) => {
          const ctx = Number(ctxRaw) || defCtx;
          const out = Number(outRaw) || defOut;
          const reservedOut = Math.min(out, Math.floor(ctx * 0.45));
          const overhead = Math.min(350, Math.floor(ctx * 0.25));
          return Math.max(600, Math.floor(Math.max(200, ctx - reservedOut - overhead) * 3.2));
        };
        const calcEmbedChars = (embRaw: string, defEmb: number) =>
          Math.max(300, Math.floor((Number(embRaw) || defEmb) * 3.0));

        const ollamaConnected = Boolean(ollamaApiBaseUrl.trim());
        const openaiConnected = Boolean(
          openaiApiBaseUrl.trim() && systemSettings?.ai.openaiApiKeyConfigured
        );

        const resolvePreviewRoute = (
          prefer: 'auto' | 'openai-compatible' | 'ollama',
          hasOpenAi: boolean,
          hasOllama: boolean
        ): {
          primary: 'ollama' | 'openai-compatible' | null;
          fallback: 'ollama' | 'openai-compatible' | null;
        } => {
          const order: Array<'ollama' | 'openai-compatible'> = [];
          if (prefer === 'ollama') {
            if (hasOllama) {
              order.push('ollama');
              if (aiFallbackOnError && hasOpenAi) order.push('openai-compatible');
            } else if (hasOpenAi) {
              order.push('openai-compatible');
            }
          } else if (prefer === 'openai-compatible') {
            if (hasOpenAi) {
              order.push('openai-compatible');
              if (aiFallbackOnError && hasOllama) order.push('ollama');
            } else if (hasOllama) {
              order.push('ollama');
            }
          } else {
            if (hasOpenAi) order.push('openai-compatible');
            if (hasOllama && (order.length === 0 || aiFallbackOnError)) order.push('ollama');
          }
          return {
            primary: order[0] ?? null,
            fallback: order[1] ?? null,
          };
        };

        const plannedLlm = resolvePreviewRoute(
          preferLlmProvider,
          Boolean(openaiConnected && openaiLlmModel.trim()),
          Boolean(ollamaConnected && ollamaLlmModel.trim())
        );
        const plannedEmbed = resolvePreviewRoute(
          preferEmbeddingProvider,
          Boolean(openaiConnected && openaiEmbeddingModel.trim()),
          Boolean(ollamaConnected && ollamaEmbeddingModel.trim())
        );

        const formatLlmNode = (p: 'ollama' | 'openai-compatible') =>
          p === 'ollama'
            ? `Ollama · ${ollamaLlmModel.trim()} (${(Number(ollamaContextMaxTokens) || 8192).toLocaleString('de-DE')} Token)`
            : `OpenAI-kompatibel · ${openaiLlmModel.trim()} (${(Number(openaiContextMaxTokens) || 32768).toLocaleString('de-DE')} Token)`;
        const formatEmbedNode = (p: 'ollama' | 'openai-compatible') =>
          p === 'ollama'
            ? `Ollama · ${ollamaEmbeddingModel.trim()} (${(Number(ollamaEmbeddingMaxTokens) || 2048).toLocaleString('de-DE')} Token)`
            : `OpenAI-kompatibel · ${openaiEmbeddingModel.trim()} (${(Number(openaiEmbeddingMaxTokens) || 8192).toLocaleString('de-DE')} Token)`;

        const providerLabelShort = (p?: 'ollama' | 'openai-compatible' | 'unconfigured' | null) =>
          p === 'ollama' ? 'Ollama' : p === 'openai-compatible' ? 'OpenAI-kompatibel' : 'Nicht aktiv';

        const activeLlmProv = systemSettings?.ai.llmProvider ?? systemSettings?.ai.provider;
        const activeEmbedProv = systemSettings?.ai.embeddingProvider ?? systemSettings?.ai.provider;

        return (
          <form onSubmit={saveAiSettings} className="space-y-6">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                    <Cpu className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                    KI-Anbindung, Modell-Priorität &amp; Ausfall-Fallback
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Steuern Sie getrennt auf Modellebene, welcher Anbieter bevorzugt für{' '}
                    <strong className="font-medium text-slate-700 dark:text-slate-300">LLM</strong>{' '}
                    und welcher für{' '}
                    <strong className="font-medium text-slate-700 dark:text-slate-300">Embeddings</strong>{' '}
                    genutzt wird. Lassen Sie bei einem Anbieter ein Modellfeld leer, übernimmt
                    automatisch der andere konfigurierte Anbieter diese Aufgabe.
                  </p>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-2.5 flex flex-wrap gap-x-5 gap-y-1">
                    <span>
                      LLM:{' '}
                      <span
                        className={`font-mono font-medium ${
                          systemSettings?.ai.enabled && activeLlmProv !== 'unconfigured'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {systemSettings?.ai.enabled && activeLlmProv && activeLlmProv !== 'unconfigured'
                          ? `${providerLabelShort(activeLlmProv)}${systemSettings.ai.llmModel ? ` (${systemSettings.ai.llmModel})` : ''}`
                          : 'Nicht aktiv'}
                      </span>
                      {systemSettings?.ai.enabled && systemSettings.ai.llmFallbackProvider && (
                        <span className="font-mono text-teal-700 dark:text-teal-400">
                          {' '}
                          → {providerLabelShort(systemSettings.ai.llmFallbackProvider)}
                        </span>
                      )}
                    </span>
                    <span>
                      Embedding:{' '}
                      <span
                        className={`font-mono font-medium ${
                          systemSettings?.ai.enabled && activeEmbedProv !== 'unconfigured'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {systemSettings?.ai.enabled &&
                        activeEmbedProv &&
                        activeEmbedProv !== 'unconfigured'
                          ? `${providerLabelShort(activeEmbedProv)}${systemSettings.ai.embeddingModel ? ` (${systemSettings.ai.embeddingModel})` : ''}`
                          : 'Nicht aktiv'}
                      </span>
                      {systemSettings?.ai.enabled && systemSettings.ai.embeddingFallbackProvider && (
                        <span className="font-mono text-teal-700 dark:text-teal-400">
                          {' '}
                          → {providerLabelShort(systemSettings.ai.embeddingFallbackProvider)}
                        </span>
                      )}
                    </span>
                  </div>
                </div>
              </div>

              <div className="space-y-3 text-sm">
                {(
                  [
                    [aiEnabled, setAiEnabled, 'KI-Pipeline aktivieren (sobald eine API eingerichtet ist)'],
                    [autoCategorize, setAutoCategorize, 'Automatisierte Kategorisierung (Typ, Absender, Schlagwörter)'],
                    [autoEmbed, setAutoEmbed, 'Automatische Vektor-Embeddings für KI-Suche berechnen'],
                    [autoCalendar, setAutoCalendar, 'Termine & Fristen automatisch in den Kalender vorschlagen'],
                    [
                      ocrFallbackOnEmpty,
                      setOcrFallbackOnEmpty,
                      'KI-Textextraktion als Fallback, wenn lokale OCR kein Ergebnis liefert (Bild/PDF)',
                    ],
                  ] as const
                ).map(([checked, setter, label]) => (
                  <label key={label} className="flex items-center gap-3 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!canEditAi}
                      checked={checked}
                      onChange={(e) => setter(e.target.checked)}
                      className="rounded border-slate-300 text-teal-700"
                    />
                    <span className="text-slate-700 dark:text-slate-300">{label}</span>
                  </label>
                ))}
              </div>

              {/* Priorität auf Modellebene & Ausfall-Fallback */}
              <div className="p-4 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="flex items-center justify-between gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      <span>LLM-Priorität (OCR, Kategorisierung, Kalender, Suche, Vision)</span>
                      {envLocks.AI_PREFER_LLM_PROVIDER && (
                        <span className="inline-flex items-center gap-0.5 text-[11px] text-amber-700 dark:text-amber-400">
                          <Lock className="w-3 h-3" /> ENV
                        </span>
                      )}
                    </label>
                    <select
                      disabled={!canEditAi || Boolean(envLocks.AI_PREFER_LLM_PROVIDER)}
                      value={preferLlmProvider}
                      onChange={(e) =>
                        setPreferLlmProvider(
                          e.target.value as 'auto' | 'openai-compatible' | 'ollama'
                        )
                      }
                      className={`w-full px-3 py-2 text-sm border rounded-lg ${
                        envLocks.AI_PREFER_LLM_PROVIDER
                          ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                          : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700'
                      }`}
                    >
                      <option value="auto">Automatisch (OpenAI-kompatibel vor Ollama)</option>
                      <option value="openai-compatible">OpenAI-kompatibel bevorzugen (Prio 1)</option>
                      <option value="ollama">Ollama bevorzugen (Prio 1)</option>
                    </select>
                  </div>

                  <div>
                    <label className="flex items-center justify-between gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      <span>Embedding-Priorität (Semantische Vektorsuche)</span>
                      {envLocks.AI_PREFER_EMBEDDING_PROVIDER && (
                        <span className="inline-flex items-center gap-0.5 text-[11px] text-amber-700 dark:text-amber-400">
                          <Lock className="w-3 h-3" /> ENV
                        </span>
                      )}
                    </label>
                    <select
                      disabled={!canEditAi || Boolean(envLocks.AI_PREFER_EMBEDDING_PROVIDER)}
                      value={preferEmbeddingProvider}
                      onChange={(e) =>
                        setPreferEmbeddingProvider(
                          e.target.value as 'auto' | 'openai-compatible' | 'ollama'
                        )
                      }
                      className={`w-full px-3 py-2 text-sm border rounded-lg ${
                        envLocks.AI_PREFER_EMBEDDING_PROVIDER
                          ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                          : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700'
                      }`}
                    >
                      <option value="auto">Automatisch (OpenAI-kompatibel vor Ollama)</option>
                      <option value="ollama">Ollama bevorzugen (Prio 1)</option>
                      <option value="openai-compatible">OpenAI-kompatibel bevorzugen (Prio 1)</option>
                    </select>
                  </div>
                </div>

                <label className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    disabled={!canEditAi || Boolean(envLocks.AI_FALLBACK_ON_ERROR)}
                    checked={aiFallbackOnError}
                    onChange={(e) => setAiFallbackOnError(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-teal-700"
                  />
                  <span className="leading-relaxed">
                    <strong className="font-medium text-slate-900 dark:text-slate-100">
                      Automatischer Ausfall-Fallback bei Fehler oder Nichterreichbarkeit
                    </strong>
                    {envLocks.AI_FALLBACK_ON_ERROR && (
                      <span className="ml-1.5 inline-flex items-center gap-0.5 text-[11px] text-amber-700 dark:text-amber-400">
                        <Lock className="w-3 h-3" /> ENV
                      </span>
                    )}
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                      Wechselt je Modelltyp (LLM bzw. Embedding) automatisch auf den zweiten
                      Anbieter, falls der priorisierte Server nicht erreichbar ist oder einen Fehler
                      meldet — sofern dort ein passendes Modell eingetragen ist (mit dessen eigener
                      Kontextlänge).
                    </span>
                  </span>
                </label>

                <div className="pt-3 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400 space-y-1.5">
                  <p className="font-medium text-slate-800 dark:text-slate-200">
                    Effektive Ausführungsreihenfolge (Vorschau):
                  </p>
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="w-20 shrink-0 font-medium text-slate-700 dark:text-slate-300">
                      LLM:
                    </span>
                    {plannedLlm.primary ? (
                      <span className="font-mono text-slate-900 dark:text-slate-100">
                        1. {formatLlmNode(plannedLlm.primary)}
                        {plannedLlm.fallback
                          ? ` → Fallback: 2. ${formatLlmNode(plannedLlm.fallback)}`
                          : ' (ohne Fallback)'}
                      </span>
                    ) : (
                      <span className="text-amber-700 dark:text-amber-400">
                        Kein LLM-Modell mit aktivem Endpunkt konfiguriert
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="w-20 shrink-0 font-medium text-slate-700 dark:text-slate-300">
                      Embedding:
                    </span>
                    {plannedEmbed.primary ? (
                      <span className="font-mono text-slate-900 dark:text-slate-100">
                        1. {formatEmbedNode(plannedEmbed.primary)}
                        {plannedEmbed.fallback
                          ? ` → Fallback: 2. ${formatEmbedNode(plannedEmbed.fallback)}`
                          : ' (ohne Fallback)'}
                      </span>
                    ) : (
                      <span className="text-amber-700 dark:text-amber-400">
                        Kein Embedding-Modell mit aktivem Endpunkt konfiguriert
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-200 dark:border-slate-800">
                <div>
                  <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                    <span>Kürzungsstrategie bei langen Dokumenten</span>
                    {envLocks.AI_TRUNCATE_STRATEGY && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                        <Lock className="w-3 h-3" />
                        ENV · Schreibgeschützt
                      </span>
                    )}
                  </label>
                  <select
                    disabled={!canEditAi || Boolean(envLocks.AI_TRUNCATE_STRATEGY)}
                    value={aiTruncateStrategy}
                    onChange={(e) => setAiTruncateStrategy(e.target.value as 'head_tail' | 'head')}
                    className={`w-full px-3 py-2 text-sm border rounded-lg ${
                      envLocks.AI_TRUNCATE_STRATEGY
                        ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 cursor-not-allowed'
                        : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                    }`}
                  >
                    <option value="head_tail">Anfang + Ende behalten (70 % / 30 % · empfohlen)</option>
                    <option value="head">Nur Anfang behalten (klassisch am Ende kürzen)</option>
                  </select>
                </div>
                <div>
                  <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                    <span>OCR-Sprachpakete (Tesseract)</span>
                    {envLocks.OCR_LANGUAGE && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                        <Lock className="w-3 h-3" />
                        ENV · Schreibgeschützt
                      </span>
                    )}
                  </label>
                  <input
                    type="text"
                    disabled={!canEditAi || Boolean(envLocks.OCR_LANGUAGE)}
                    readOnly={Boolean(envLocks.OCR_LANGUAGE)}
                    value={ocrLanguage}
                    onChange={(e) => setOcrLanguage(e.target.value)}
                    placeholder="deu+eng"
                    className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                      envLocks.OCR_LANGUAGE
                        ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 cursor-not-allowed'
                        : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                    }`}
                  />
                </div>
              </div>
            </div>

            {/* Native Ollama API Konfiguration + eigene Kontextlänge */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Ollama API (nativ: <code className="font-mono text-xs">/api/chat</code> &amp;{' '}
                    <code className="font-mono text-xs">/api/embed</code>)
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Verbinden Sie einen Ollama-Server ohne API-Schlüssel (oder optional mit{' '}
                    <code className="font-mono">OLLAMA_API_KEY</code> über Server-ENV bei Reverse-Proxy).
                  </p>
                </div>
                {canEditAi && (
                  <button
                    type="button"
                    disabled={aiTesting !== null}
                    onClick={() => void handleTestAiConnection('ollama')}
                    className="px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-100 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 rounded-lg whitespace-nowrap cursor-pointer"
                  >
                    {aiTesting === 'ollama' ? 'Teste Ollama…' : 'Ollama testen & Modelle laden'}
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                    <span>Ollama Endpunkt-URL (OLLAMA_API_BASE_URL)</span>
                    {envLocks.OLLAMA_API_BASE_URL && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                        <Lock className="w-3 h-3" />
                        ENV · Schreibgeschützt
                      </span>
                    )}
                  </label>
                  <input
                    type="url"
                    disabled={!canEditAi || Boolean(envLocks.OLLAMA_API_BASE_URL)}
                    readOnly={Boolean(envLocks.OLLAMA_API_BASE_URL)}
                    value={ollamaApiBaseUrl}
                    onChange={(e) => setOllamaApiBaseUrl(e.target.value)}
                    placeholder="https://ollama.meine-domain.de"
                    className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                      envLocks.OLLAMA_API_BASE_URL
                        ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 cursor-not-allowed'
                        : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                    }`}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                    <span>
                      Ollama Bearer-Token / API-Key (optional, AES-256 verschlüsselt in DB)
                      {!envLocks.OLLAMA_API_KEY && systemSettings?.ai.ollamaApiKeyConfigured && (
                        <span className="text-emerald-700 dark:text-emerald-400 ml-1.5">
                          · Verschlüsselt gespeichert (leer lassen zum Beibehalten)
                        </span>
                      )}
                    </span>
                    {envLocks.OLLAMA_API_KEY && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                        <Lock className="w-3 h-3" />
                        ENV · Schreibgeschützt
                      </span>
                    )}
                  </label>
                  <input
                    type="password"
                    autoComplete="new-password"
                    disabled={!canEditAi || Boolean(envLocks.OLLAMA_API_KEY)}
                    readOnly={Boolean(envLocks.OLLAMA_API_KEY)}
                    value={ollamaApiKeyInput}
                    onChange={(e) => setOllamaApiKeyInput(e.target.value)}
                    placeholder={
                      envLocks.OLLAMA_API_KEY
                        ? 'Über OLLAMA_API_KEY (ENV) aktiv'
                        : systemSettings?.ai.ollamaApiKeyConfigured
                          ? '•••••••• (neuen Schlüssel eingeben zum Überschreiben)'
                          : 'Optional — nur für geschützte Ollama-Reverse-Proxys'
                    }
                    className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                      envLocks.OLLAMA_API_KEY
                        ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 cursor-not-allowed'
                        : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                    }`}
                  />
                </div>
                <div>
                  <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                    <span>Ollama LLM-Modell (OLLAMA_LLM_MODEL)</span>
                    {envLocks.OLLAMA_LLM_MODEL && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                        <Lock className="w-3 h-3" />
                        ENV · Schreibgeschützt
                      </span>
                    )}
                  </label>
                  <input
                    type="text"
                    disabled={!canEditAi || Boolean(envLocks.OLLAMA_LLM_MODEL)}
                    readOnly={Boolean(envLocks.OLLAMA_LLM_MODEL)}
                    value={ollamaLlmModel}
                    onChange={(e) => setOllamaLlmModel(e.target.value)}
                    placeholder="z. B. llama3.2 (leer = nicht für LLM nutzen)"
                    className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                      envLocks.OLLAMA_LLM_MODEL
                        ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 cursor-not-allowed'
                        : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                    }`}
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Leer lassen, falls Ollama nur für Embeddings genutzt werden soll.
                  </p>
                </div>
                <div>
                  <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                    <span>Ollama Embedding-Modell (OLLAMA_EMBEDDING_MODEL)</span>
                    {envLocks.OLLAMA_EMBEDDING_MODEL && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                        <Lock className="w-3 h-3" />
                        ENV · Schreibgeschützt
                      </span>
                    )}
                  </label>
                  <input
                    type="text"
                    disabled={!canEditAi || Boolean(envLocks.OLLAMA_EMBEDDING_MODEL)}
                    readOnly={Boolean(envLocks.OLLAMA_EMBEDDING_MODEL)}
                    value={ollamaEmbeddingModel}
                    onChange={(e) => setOllamaEmbeddingModel(e.target.value)}
                    placeholder="z. B. nomic-embed-text (leer = nicht für Embeddings)"
                    className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                      envLocks.OLLAMA_EMBEDDING_MODEL
                        ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 cursor-not-allowed'
                        : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                    }`}
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Leer lassen, falls Ollama nur für LLM genutzt werden soll.
                  </p>
                </div>
              </div>

              {/* Ollama Kontextlänge & Token-Limits */}
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      Kontextlänge &amp; Token-Limits für Ollama
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Steuert <code className="font-mono">num_ctx</code>,{' '}
                      <code className="font-mono">num_predict</code> und die Eingabekürzung gezielt
                      für Ihren Ollama-Server.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        ['4K', 4096, 1024, 1024],
                        ['8K', 8192, 2048, 2048],
                        ['16K', 16384, 2048, 2048],
                        ['32K', 32768, 4096, 4096],
                      ] as const
                    ).map(([label, ctx, out, emb]) => (
                      <button
                        key={label}
                        type="button"
                        onClick={() => {
                          if (!envLocks.OLLAMA_CONTEXT_MAX_TOKENS) setOllamaContextMaxTokens(String(ctx));
                          if (!envLocks.OLLAMA_MAX_OUTPUT_TOKENS) setOllamaMaxOutputTokens(String(out));
                          if (!envLocks.OLLAMA_EMBEDDING_MAX_TOKENS)
                            setOllamaEmbeddingMaxTokens(String(emb));
                        }}
                        className="px-2 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                      <span>LLM-Kontextlänge (num_ctx)</span>
                      {envLocks.OLLAMA_CONTEXT_MAX_TOKENS && (
                        <Lock className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                      )}
                    </label>
                    <input
                      type="number"
                      min={512}
                      max={262144}
                      step={256}
                      disabled={!canEditAi || Boolean(envLocks.OLLAMA_CONTEXT_MAX_TOKENS)}
                      readOnly={Boolean(envLocks.OLLAMA_CONTEXT_MAX_TOKENS)}
                      value={ollamaContextMaxTokens}
                      onChange={(e) => setOllamaContextMaxTokens(e.target.value)}
                      className={`w-full px-3 py-2 text-sm font-mono tabular-nums border rounded-lg ${
                        envLocks.OLLAMA_CONTEXT_MAX_TOKENS
                          ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                          : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                      }`}
                    />
                    <p className="text-[11px] text-slate-500 mt-1">
                      ≈ {calcInputChars(ollamaContextMaxTokens, ollamaMaxOutputTokens, 8192, 2048).toLocaleString('de-DE')}{' '}
                      Zeichen Eingabe-Budget
                    </p>
                  </div>
                  <div>
                    <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                      <span>Max. Antwortlänge (num_predict)</span>
                      {envLocks.OLLAMA_MAX_OUTPUT_TOKENS && (
                        <Lock className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                      )}
                    </label>
                    <input
                      type="number"
                      min={128}
                      max={32768}
                      step={128}
                      disabled={!canEditAi || Boolean(envLocks.OLLAMA_MAX_OUTPUT_TOKENS)}
                      readOnly={Boolean(envLocks.OLLAMA_MAX_OUTPUT_TOKENS)}
                      value={ollamaMaxOutputTokens}
                      onChange={(e) => setOllamaMaxOutputTokens(e.target.value)}
                      className={`w-full px-3 py-2 text-sm font-mono tabular-nums border rounded-lg ${
                        envLocks.OLLAMA_MAX_OUTPUT_TOKENS
                          ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                          : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                      }`}
                    />
                    <p className="text-[11px] text-slate-500 mt-1">128–32.768 Output-Token</p>
                  </div>
                  <div>
                    <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                      <span>Embedding-Kontextlänge</span>
                      {envLocks.OLLAMA_EMBEDDING_MAX_TOKENS && (
                        <Lock className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                      )}
                    </label>
                    <input
                      type="number"
                      min={128}
                      max={32768}
                      step={128}
                      disabled={!canEditAi || Boolean(envLocks.OLLAMA_EMBEDDING_MAX_TOKENS)}
                      readOnly={Boolean(envLocks.OLLAMA_EMBEDDING_MAX_TOKENS)}
                      value={ollamaEmbeddingMaxTokens}
                      onChange={(e) => setOllamaEmbeddingMaxTokens(e.target.value)}
                      className={`w-full px-3 py-2 text-sm font-mono tabular-nums border rounded-lg ${
                        envLocks.OLLAMA_EMBEDDING_MAX_TOKENS
                          ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                          : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                      }`}
                    />
                    <p className="text-[11px] text-slate-500 mt-1">
                      ≈ {calcEmbedChars(ollamaEmbeddingMaxTokens, 2048).toLocaleString('de-DE')}{' '}
                      Zeichen (Embedding)
                    </p>
                  </div>
                </div>
              </div>

              {aiTestResult?.provider === 'ollama' && (
                <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs space-y-2">
                  <p className="font-medium text-emerald-700 dark:text-emerald-400">
                    Ollama erreichbar ({aiTestResult.latencyMs} ms) · {aiTestResult.models.length}{' '}
                    installierte Modelle
                  </p>
                  {aiTestResult.models.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {aiTestResult.models.slice(0, 12).map((modelName) => (
                        <button
                          key={modelName}
                          type="button"
                          disabled={Boolean(envLocks.OLLAMA_LLM_MODEL)}
                          onClick={() => {
                            if (/embed/i.test(modelName)) {
                              if (!envLocks.OLLAMA_EMBEDDING_MODEL) setOllamaEmbeddingModel(modelName);
                            } else {
                              if (!envLocks.OLLAMA_LLM_MODEL) setOllamaLlmModel(modelName);
                            }
                          }}
                          className="px-2 py-1 font-mono text-[11px] text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-900 rounded cursor-pointer"
                        >
                          {modelName}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* OpenAI-kompatible API Konfiguration + eigene Kontextlänge */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    OpenAI-kompatible API (<code className="font-mono text-xs">/v1/chat/completions</code>{' '}
                    &amp; <code className="font-mono text-xs">/v1/embeddings</code>)
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Für OpenAI, LiteLLM, vLLM oder kompatible Gateways.{' '}
                    <code className="font-mono">OPENAI_API_KEY</code>:{' '}
                    <span
                      className={
                        systemSettings?.ai.openaiApiKeyConfigured
                          ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                          : 'text-amber-700 dark:text-amber-400'
                      }
                    >
                      {systemSettings?.ai.openaiApiKeySource === 'env'
                        ? 'über Server-ENV gesetzt'
                        : systemSettings?.ai.openaiApiKeySource === 'db'
                          ? 'AES-256-GCM verschlüsselt in DB gespeichert'
                          : systemSettings?.ai.openaiApiKeyDecryptionUnavailable
                            ? 'nicht entschlüsselbar — bitte neu eingeben'
                            : 'nicht gesetzt'}
                    </span>
                  </p>
                </div>
                {canEditAi && (
                  <button
                    type="button"
                    disabled={aiTesting !== null}
                    onClick={() => void handleTestAiConnection('openai-compatible')}
                    className="px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-100 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 rounded-lg whitespace-nowrap cursor-pointer"
                  >
                    {aiTesting === 'openai-compatible' ? 'Teste API…' : 'OpenAI-API testen'}
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                    <span>OpenAI-kompatible Endpunkt-URL (OPENAI_API_BASE_URL)</span>
                    {envLocks.OPENAI_API_BASE_URL && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                        <Lock className="w-3 h-3" />
                        ENV · Schreibgeschützt
                      </span>
                    )}
                  </label>
                  <input
                    type="url"
                    disabled={!canEditAi || Boolean(envLocks.OPENAI_API_BASE_URL)}
                    readOnly={Boolean(envLocks.OPENAI_API_BASE_URL)}
                    value={openaiApiBaseUrl}
                    onChange={(e) => setOpenaiApiBaseUrl(e.target.value)}
                    placeholder="https://api.openai.com/v1"
                    className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                      envLocks.OPENAI_API_BASE_URL
                        ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 cursor-not-allowed'
                        : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                    }`}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                    <span>
                      OpenAI-kompatibler API-Key (OPENAI_API_KEY · AES-256 verschlüsselt in DB)
                      {!envLocks.OPENAI_API_KEY && systemSettings?.ai.openaiApiKeyConfigured && (
                        <span className="text-emerald-700 dark:text-emerald-400 ml-1.5">
                          · Verschlüsselt gespeichert (leer lassen zum Beibehalten)
                        </span>
                      )}
                    </span>
                    {envLocks.OPENAI_API_KEY && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                        <Lock className="w-3 h-3" />
                        ENV · Schreibgeschützt
                      </span>
                    )}
                  </label>
                  <input
                    type="password"
                    autoComplete="new-password"
                    disabled={!canEditAi || Boolean(envLocks.OPENAI_API_KEY)}
                    readOnly={Boolean(envLocks.OPENAI_API_KEY)}
                    value={openaiApiKeyInput}
                    onChange={(e) => setOpenaiApiKeyInput(e.target.value)}
                    placeholder={
                      envLocks.OPENAI_API_KEY
                        ? 'Über OPENAI_API_KEY (ENV) aktiv'
                        : systemSettings?.ai.openaiApiKeyConfigured
                          ? '•••••••• (neuen API-Key eingeben zum Überschreiben)'
                          : 'sk-… (wird AES-256-GCM verschlüsselt in der DB gespeichert)'
                    }
                    className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                      envLocks.OPENAI_API_KEY
                        ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 cursor-not-allowed'
                        : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                    }`}
                  />
                </div>
                <div>
                  <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                    <span>OpenAI-kompatibles LLM-Modell</span>
                    {envLocks.OPENAI_LLM_MODEL && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                        <Lock className="w-3 h-3" />
                        ENV · Schreibgeschützt
                      </span>
                    )}
                  </label>
                  <input
                    type="text"
                    disabled={!canEditAi || Boolean(envLocks.OPENAI_LLM_MODEL)}
                    readOnly={Boolean(envLocks.OPENAI_LLM_MODEL)}
                    value={openaiLlmModel}
                    onChange={(e) => setOpenaiLlmModel(e.target.value)}
                    placeholder="z. B. gpt-4o-mini (leer = nicht für LLM nutzen)"
                    className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                      envLocks.OPENAI_LLM_MODEL
                        ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 cursor-not-allowed'
                        : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                    }`}
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Leer lassen, falls OpenAI-kompatibel nur für Embeddings genutzt werden soll.
                  </p>
                </div>
                <div>
                  <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                    <span>OpenAI-kompatibles Embedding-Modell</span>
                    {envLocks.OPENAI_EMBEDDING_MODEL && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                        <Lock className="w-3 h-3" />
                        ENV · Schreibgeschützt
                      </span>
                    )}
                  </label>
                  <input
                    type="text"
                    disabled={!canEditAi || Boolean(envLocks.OPENAI_EMBEDDING_MODEL)}
                    readOnly={Boolean(envLocks.OPENAI_EMBEDDING_MODEL)}
                    value={openaiEmbeddingModel}
                    onChange={(e) => setOpenaiEmbeddingModel(e.target.value)}
                    placeholder="z. B. text-embedding-3-small (leer = nicht für Embeddings)"
                    className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                      envLocks.OPENAI_EMBEDDING_MODEL
                        ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 cursor-not-allowed'
                        : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                    }`}
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Leer lassen, falls OpenAI-kompatibel nur für LLM genutzt werden soll.
                  </p>
                </div>
              </div>

              {/* OpenAI-kompatible Kontextlänge & Token-Limits */}
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      Kontextlänge &amp; Token-Limits für OpenAI-kompatible API
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Unabhängiges Kontext- &amp; Antwortbudget (<code className="font-mono">max_tokens</code>)
                      für Cloud-APIs, LiteLLM oder vLLM.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        ['8K', 8192, 2048, 2048],
                        ['32K', 32768, 4096, 8192],
                        ['64K', 65536, 4096, 8192],
                        ['128K', 131072, 8192, 8192],
                      ] as const
                    ).map(([label, ctx, out, emb]) => (
                      <button
                        key={label}
                        type="button"
                        onClick={() => {
                          if (!envLocks.OPENAI_CONTEXT_MAX_TOKENS) setOpenaiContextMaxTokens(String(ctx));
                          if (!envLocks.OPENAI_MAX_OUTPUT_TOKENS) setOpenaiMaxOutputTokens(String(out));
                          if (!envLocks.OPENAI_EMBEDDING_MAX_TOKENS)
                            setOpenaiEmbeddingMaxTokens(String(emb));
                        }}
                        className="px-2 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                      <span>LLM-Kontextlänge (max. Token)</span>
                      {envLocks.OPENAI_CONTEXT_MAX_TOKENS && (
                        <Lock className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                      )}
                    </label>
                    <input
                      type="number"
                      min={512}
                      max={262144}
                      step={256}
                      disabled={!canEditAi || Boolean(envLocks.OPENAI_CONTEXT_MAX_TOKENS)}
                      readOnly={Boolean(envLocks.OPENAI_CONTEXT_MAX_TOKENS)}
                      value={openaiContextMaxTokens}
                      onChange={(e) => setOpenaiContextMaxTokens(e.target.value)}
                      className={`w-full px-3 py-2 text-sm font-mono tabular-nums border rounded-lg ${
                        envLocks.OPENAI_CONTEXT_MAX_TOKENS
                          ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                          : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                      }`}
                    />
                    <p className="text-[11px] text-slate-500 mt-1">
                      ≈ {calcInputChars(openaiContextMaxTokens, openaiMaxOutputTokens, 32768, 4096).toLocaleString('de-DE')}{' '}
                      Zeichen Eingabe-Budget
                    </p>
                  </div>
                  <div>
                    <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                      <span>Max. Antwortlänge (max_tokens)</span>
                      {envLocks.OPENAI_MAX_OUTPUT_TOKENS && (
                        <Lock className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                      )}
                    </label>
                    <input
                      type="number"
                      min={128}
                      max={32768}
                      step={128}
                      disabled={!canEditAi || Boolean(envLocks.OPENAI_MAX_OUTPUT_TOKENS)}
                      readOnly={Boolean(envLocks.OPENAI_MAX_OUTPUT_TOKENS)}
                      value={openaiMaxOutputTokens}
                      onChange={(e) => setOpenaiMaxOutputTokens(e.target.value)}
                      className={`w-full px-3 py-2 text-sm font-mono tabular-nums border rounded-lg ${
                        envLocks.OPENAI_MAX_OUTPUT_TOKENS
                          ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                          : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                      }`}
                    />
                    <p className="text-[11px] text-slate-500 mt-1">128–32.768 Output-Token</p>
                  </div>
                  <div>
                    <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                      <span>Embedding-Kontextlänge</span>
                      {envLocks.OPENAI_EMBEDDING_MAX_TOKENS && (
                        <Lock className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                      )}
                    </label>
                    <input
                      type="number"
                      min={128}
                      max={32768}
                      step={128}
                      disabled={!canEditAi || Boolean(envLocks.OPENAI_EMBEDDING_MAX_TOKENS)}
                      readOnly={Boolean(envLocks.OPENAI_EMBEDDING_MAX_TOKENS)}
                      value={openaiEmbeddingMaxTokens}
                      onChange={(e) => setOpenaiEmbeddingMaxTokens(e.target.value)}
                      className={`w-full px-3 py-2 text-sm font-mono tabular-nums border rounded-lg ${
                        envLocks.OPENAI_EMBEDDING_MAX_TOKENS
                          ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                          : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                      }`}
                    />
                    <p className="text-[11px] text-slate-500 mt-1">
                      ≈ {calcEmbedChars(openaiEmbeddingMaxTokens, 8192).toLocaleString('de-DE')}{' '}
                      Zeichen (Embedding)
                    </p>
                  </div>
                </div>
              </div>

              {aiTestResult?.provider === 'openai-compatible' && (
                <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-emerald-700 dark:text-emerald-400 font-medium">
                  OpenAI-kompatible API erreichbar ({aiTestResult.latencyMs} ms) ·{' '}
                  {aiTestResult.models.length} Modelle verfügbar
                </div>
              )}

              <p className="text-xs text-slate-500 dark:text-slate-400 flex items-start gap-2 pt-1">
                <KeyRound className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>
                  Über das Webinterface eingegebene API-Schlüssel (<code className="font-mono">OPENAI_API_KEY</code>,{' '}
                  <code className="font-mono">OLLAMA_API_KEY</code>) werden{' '}
                  <strong className="font-medium">AES-256-GCM verschlüsselt</strong> in der Datenbank gespeichert.
                  Über Server-ENV gesetzte Werte haben stets Vorrang und sind schreibgeschützt.
                  {systemSettings?.secretVault && !systemSettings.secretVault.keyPersistent && (
                    <span className="text-amber-700 dark:text-amber-400">
                      {' '}
                      Für dauerhafte Entschlüsselung nach Neustarts bitte{' '}
                      <code className="font-mono">SECRETS_ENCRYPTION_KEY</code> oder{' '}
                      <code className="font-mono">STORAGE_ENCRYPTION_KEY</code> setzen.
                    </span>
                  )}
                </span>
              </p>

              {canEditAi && (
                <div className="flex justify-end pt-3 border-t border-slate-100 dark:border-slate-800">
                  <button
                    type="submit"
                    className="px-4 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg cursor-pointer"
                  >
                    KI-Einstellungen speichern
                  </button>
                </div>
              )}
            </div>
          </form>
        );
      })()}

      {section === 'database' && canManageSettings && (
        <div className="space-y-6">
          {/* 1. Aktiver Status & Schnellwechsel */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Database className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                  Datenbank-Status &amp; Live-Umschaltung (SQLite &amp; MariaDB)
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Wechseln Sie im laufenden Betrieb zwischen eingebetteter SQLite-Datei (WAL-Modus)
                  und einem MariaDB-Server (10.11 / 11.x) oder konvertieren Sie den kompletten
                  Datenbestand bidirektional.
                </p>
              </div>
              <div className="text-right shrink-0">
                <p className="text-[11px] text-slate-500">Aktiver Treiber</p>
                <p className="font-mono text-sm font-semibold text-teal-700 dark:text-teal-400">
                  {systemSettings?.db?.activeDriver === 'mariadb' ? 'MariaDB' : 'SQLite'}
                </p>
              </div>
            </div>

            <dl className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-4 border-t border-slate-200 dark:border-slate-800 text-xs">
              <div>
                <dt className="text-slate-500">SQLite-Datei</dt>
                <dd className="font-mono text-slate-900 dark:text-slate-100 mt-1 break-all">
                  {systemSettings?.db?.sqliteFilename || 'archivium.db'}
                </dd>
                <dd className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5">
                  {systemSettings?.db?.sqliteExists
                    ? `Vorhanden · ${formatBytes(systemSettings.db.sqliteSizeBytes)}`
                    : 'Noch nicht erstellt'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">MariaDB-Zielserver</dt>
                <dd className="font-mono text-slate-900 dark:text-slate-100 mt-1 break-all">
                  {systemSettings?.db?.mariadb.host || '127.0.0.1'}:
                  {systemSettings?.db?.mariadb.port || 3306}/{systemSettings?.db?.mariadb.database || 'archivium'}
                </dd>
                <dd className="text-[11px] text-slate-500 mt-0.5">
                  Benutzer: {systemSettings?.db?.mariadb.user || 'archivium'}
                  {systemSettings?.db?.mariadb.ssl ? ' · TLS/SSL' : ''}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">MariaDB-Passwortstatus</dt>
                <dd
                  className={`font-medium mt-1 ${
                    systemSettings?.db?.mariadbPasswordSet
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-amber-700 dark:text-amber-400'
                  }`}
                >
                  {systemSettings?.db?.mariadbPasswordFromEnv
                    ? 'Aus Server-Umgebung (MARIADB_PASSWORD)'
                    : systemSettings?.db?.mariadbPasswordSet
                      ? 'Im Arbeitsspeicher aktiv (Laufzeit)'
                      : 'Nicht hinterlegt'}
                </dd>
                <dd className="text-[11px] text-slate-500 mt-0.5">
                  Passwörter werden niemals unverschlüsselt auf Festplatte gespeichert.
                </dd>
              </div>
            </dl>

            {systemSettings?.db?.lastStartupError && (
              <div className="p-3.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 space-y-1">
                <p className="font-semibold">
                  MariaDB war beim Serverstart nicht erreichbar — vorübergehend auf SQLite
                  zurückgefallen
                </p>
                <p className="font-mono text-[11px] break-all">
                  {systemSettings.db.lastStartupError}
                </p>
              </div>
            )}

            {canManageSettings && (
              <div className="flex flex-wrap items-center gap-3 pt-4 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  disabled={
                    dbBusy !== null ||
                    systemSettings?.db?.activeDriver === 'sqlite' ||
                    (Boolean(dbEnvLocks?.DB_DRIVER) &&
                      (systemSettings?.db?.configuredDriver || systemSettings?.db?.activeDriver) !==
                        'sqlite')
                  }
                  onClick={() => void handleSwitchDriver('sqlite')}
                  className="px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-100 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Auf SQLite umschalten
                </button>
                <button
                  type="button"
                  disabled={
                    dbBusy !== null ||
                    systemSettings?.db?.activeDriver === 'mariadb' ||
                    (Boolean(dbEnvLocks?.DB_DRIVER) &&
                      (systemSettings?.db?.configuredDriver || systemSettings?.db?.activeDriver) !==
                        'mariadb')
                  }
                  onClick={() => void handleSwitchDriver('mariadb')}
                  className="px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-100 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Server className="w-3.5 h-3.5" />
                  Auf MariaDB umschalten
                </button>
                {dbEnvLocks?.DB_DRIVER ? (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                    <Lock className="w-3 h-3" />
                    DB_DRIVER ist durch Server-ENV vorgegeben
                    {systemSettings?.db?.configuredDriver &&
                    systemSettings.db.configuredDriver !== systemSettings.db.activeDriver
                      ? ` (${systemSettings.db.configuredDriver} — Wiederverbindung möglich)`
                      : ' (Schreibgeschützt)'}
                  </span>
                ) : (
                  <span className="text-[11px] text-slate-500">
                    Hinweis: Zum Übertragen vorhandener Daten zuerst die Konvertierung unten ausführen.
                  </span>
                )}
              </div>
            )}
          </div>

          {/* 1a. Papierkorb & Aufbewahrungsdauer */}
          <form
            onSubmit={handleSaveTrashRetention}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Trash2 className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                  Papierkorb &amp; Aufbewahrungsdauer
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-2xl">
                  Gelöschte Dokumente werden nicht sofort vernichtet, sondern in den Papierkorb
                  verschoben. Legen Sie hier fest, nach wie vielen Tagen abgelaufene Dokumente
                  inklusive ihrer Dateien und Kalendereinträge automatisch endgültig gelöscht werden.
                </p>
              </div>
              <div className="text-right shrink-0">
                <p className="text-[11px] text-slate-500">Aktive Frist</p>
                <p className="font-mono text-sm font-semibold text-teal-700 dark:text-teal-400">
                  {formatTrashRetentionLabel(trashStats?.retentionDays ?? 30)}
                </p>
              </div>
            </div>

            <dl className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-4 border-t border-slate-200 dark:border-slate-800 text-xs">
              <div>
                <dt className="text-slate-500">Dokumente im Papierkorb</dt>
                <dd className="font-mono text-base font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                  {(trashStats?.trashedCount ?? 0).toLocaleString('de-DE')}
                </dd>
                <dd className="text-[11px] text-slate-500 mt-0.5">
                  {(trashStats?.expiredCount ?? 0) > 0
                    ? `${trashStats?.expiredCount} fällig zur Bereinigung`
                    : 'Alle innerhalb der Frist'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Belegter Speicher</dt>
                <dd className="font-mono text-base font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                  {formatBytes(trashStats?.totalSizeBytes ?? 0)}
                </dd>
                <dd className="text-[11px] text-slate-500 mt-0.5">
                  Originaldateien &amp; Archiv-PDFs
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Ältester Papierkorb-Eintrag</dt>
                <dd className="font-mono text-sm font-medium tabular-nums text-slate-900 dark:text-slate-100 mt-1">
                  {formatTimestampDe(trashStats?.oldestDeletedAt)}
                </dd>
                <dd className="text-[11px] text-slate-500 mt-0.5">
                  Automatische Prüfung stündlich
                </dd>
              </div>
            </dl>

            <div className="grid grid-cols-1 sm:grid-cols-6 gap-4 pt-2 border-t border-slate-200 dark:border-slate-800 items-end">
              <div className={trashPreset === 'custom' ? 'sm:col-span-4' : 'sm:col-span-6'}>
                <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                  <span>Aufbewahrungsdauer im Papierkorb</span>
                  {(trashStats?.retentionLockedByEnv || envLocks.TRASH_RETENTION_DAYS) && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400">
                      <Lock className="w-3 h-3" /> ENV · Schreibgeschützt
                    </span>
                  )}
                </label>
                <select
                  disabled={
                    !canManageSettings ||
                    trashBusy !== null ||
                    Boolean(trashStats?.retentionLockedByEnv || envLocks.TRASH_RETENTION_DAYS)
                  }
                  value={trashPreset}
                  onChange={(e) => setTrashPreset(e.target.value)}
                  className={`w-full px-3 py-2 text-sm border rounded-lg ${
                    trashStats?.retentionLockedByEnv || envLocks.TRASH_RETENTION_DAYS
                      ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                      : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                  }`}
                >
                  <option value="7">7 Tage (1 Woche)</option>
                  <option value="14">14 Tage (2 Wochen)</option>
                  <option value="30">30 Tage (1 Monat · Standard)</option>
                  <option value="60">60 Tage (2 Monate)</option>
                  <option value="90">90 Tage (3 Monate)</option>
                  <option value="180">180 Tage (6 Monate)</option>
                  <option value="365">1 Jahr (365 Tage)</option>
                  <option value="0">Niemals automatisch löschen (nur manuell leeren)</option>
                  <option value="custom">Benutzerdefiniert (Anzahl Tage festlegen)</option>
                </select>
              </div>

              {trashPreset === 'custom' && (
                <div className="sm:col-span-2">
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                    Tage (1–3.650)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={3650}
                    required
                    disabled={
                      !canManageSettings ||
                      trashBusy !== null ||
                      Boolean(trashStats?.retentionLockedByEnv || envLocks.TRASH_RETENTION_DAYS)
                    }
                    value={trashCustomDays}
                    onChange={(e) => setTrashCustomDays(e.target.value)}
                    placeholder="30"
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  />
                </div>
              )}
            </div>

            {lastTrashPurgeResult && (
              <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
                Letzte Papierkorb-Bereinigung: {lastTrashPurgeResult.deletedCount} Dokument(e)
                endgültig gelöscht ({formatBytes(lastTrashPurgeResult.freedBytes)} freigegeben) ·
                Verbleibend: {lastTrashPurgeResult.remainingCount}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="submit"
                disabled={
                  !canManageSettings ||
                  trashBusy !== null ||
                  Boolean(trashStats?.retentionLockedByEnv || envLocks.TRASH_RETENTION_DAYS)
                }
                className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                {trashBusy === 'save' ? 'Speichere…' : 'Aufbewahrungsdauer speichern'}
              </button>
              <button
                type="button"
                disabled={
                  !canManageSettings ||
                  trashBusy !== null ||
                  (trashStats?.retentionDays ?? 30) === 0
                }
                onClick={() => void handlePurgeExpiredTrash()}
                title={
                  (trashStats?.retentionDays ?? 30) === 0
                    ? 'Bei „Niemals automatisch löschen“ werden keine Dokumente entfernt'
                    : 'Jetzt alle abgelaufenen Papierkorb-Dokumente endgültig löschen'
                }
                className="px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-100 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {trashBusy === 'purge'
                  ? 'Bereinige…'
                  : 'Abgelaufene Dokumente jetzt bereinigen'}
              </button>
            </div>
          </form>

          {/* 1b. E-Mail-Merkliste & Datenbank-Aufbewahrung */}
          <form
            onSubmit={handleSaveEmailLedgerRetention}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Clock className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                  E-Mail-Merkliste &amp; Speicherfrist (Datenbank-Größenkontrolle)
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-2xl">
                  Archivium merkt sich jede bereits geprüfte E-Mail unabhängig vom Postfach-Status,
                  damit E-Mails nicht erneut eingelesen werden. Hier legen Sie fest, wie lange diese
                  Merkliste und das Abrufprotokoll gespeichert bleiben, bevor alte Einträge
                  automatisch bereinigt werden.
                </p>
              </div>
              <div className="text-right shrink-0">
                <p className="text-[11px] text-slate-500">Aktive Regel</p>
                <p className="font-mono text-sm font-semibold text-teal-700 dark:text-teal-400">
                  {formatRetentionLabel(ledgerStats?.retentionDays ?? 0)}
                </p>
              </div>
            </div>

            <dl className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-4 border-t border-slate-200 dark:border-slate-800 text-xs">
              <div>
                <dt className="text-slate-500">Gemerkte E-Mails (Merkliste)</dt>
                <dd className="font-mono text-base font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                  {(ledgerStats?.processedCount ?? 0).toLocaleString('de-DE')}
                </dd>
                <dd className="text-[11px] text-slate-500 mt-0.5">
                  Manipulationssicherer Duplikatschutz
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">E-Mail-Abrufprotokolle</dt>
                <dd className="font-mono text-base font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                  {(ledgerStats?.logsCount ?? 0).toLocaleString('de-DE')}
                </dd>
                <dd className="text-[11px] text-slate-500 mt-0.5">
                  Historie einzelner IMAP-Importschritte
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Ältester Merklisten-Eintrag</dt>
                <dd className="font-mono text-sm font-medium tabular-nums text-slate-900 dark:text-slate-100 mt-1">
                  {formatTimestampDe(ledgerStats?.oldestProcessedAt)}
                </dd>
                <dd className="text-[11px] text-slate-500 mt-0.5">
                  Automatische Bereinigung alle 6 Stunden
                </dd>
              </div>
            </dl>

            <div className="grid grid-cols-1 sm:grid-cols-6 gap-4 pt-2 border-t border-slate-200 dark:border-slate-800 items-end">
              <div className={ledgerPreset === 'custom' ? 'sm:col-span-4' : 'sm:col-span-6'}>
                <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                  <span>Aufbewahrungsdauer der E-Mail-Merkliste</span>
                  {(ledgerStats?.retentionLockedByEnv || envLocks.EMAIL_LEDGER_RETENTION_DAYS) && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400">
                      <Lock className="w-3 h-3" /> ENV · Schreibgeschützt
                    </span>
                  )}
                </label>
                <select
                  disabled={
                    !canManageSettings ||
                    ledgerBusy !== null ||
                    Boolean(ledgerStats?.retentionLockedByEnv || envLocks.EMAIL_LEDGER_RETENTION_DAYS)
                  }
                  value={ledgerPreset}
                  onChange={(e) => setLedgerPreset(e.target.value)}
                  className={`w-full px-3 py-2 text-sm border rounded-lg ${
                    ledgerStats?.retentionLockedByEnv || envLocks.EMAIL_LEDGER_RETENTION_DAYS
                      ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                      : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                  }`}
                >
                  <option value="0">Für immer speichern (keine automatische Löschung)</option>
                  <option value="90">90 Tage (3 Monate)</option>
                  <option value="180">180 Tage (6 Monate)</option>
                  <option value="365">1 Jahr (365 Tage)</option>
                  <option value="730">2 Jahre (730 Tage)</option>
                  <option value="1095">3 Jahre (1.095 Tage)</option>
                  <option value="1825">5 Jahre (1.825 Tage)</option>
                  <option value="3650">10 Jahre (3.650 Tage)</option>
                  <option value="custom">Benutzerdefiniert (Anzahl Tage festlegen)</option>
                </select>
              </div>

              {ledgerPreset === 'custom' && (
                <div className="sm:col-span-2">
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                    Tage (7–36.500)
                  </label>
                  <input
                    type="number"
                    min={7}
                    max={36500}
                    required
                    disabled={
                      !canManageSettings ||
                      ledgerBusy !== null ||
                      Boolean(
                        ledgerStats?.retentionLockedByEnv || envLocks.EMAIL_LEDGER_RETENTION_DAYS
                      )
                    }
                    value={ledgerCustomDays}
                    onChange={(e) => setLedgerCustomDays(e.target.value)}
                    placeholder="365"
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  />
                </div>
              )}
            </div>

            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              Hinweis: Archivierte Dokumente und PDFs bleiben von dieser Bereinigung vollständig
              unberührt — es werden ausschließlich abgelaufene Einträge aus der internen
              E-Mail-Merkliste sowie dem Abrufprotokoll entfernt.
            </p>

            {lastPurgeResult && (
              <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
                Letzte Bereinigung: {lastPurgeResult.deletedProcessed} Merklisten-Einträge &amp;{' '}
                {lastPurgeResult.deletedLogs} Protokolle entfernt · Verbleibend:{' '}
                {lastPurgeResult.remainingProcessed} / {lastPurgeResult.remainingLogs}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="submit"
                disabled={
                  !canManageSettings ||
                  ledgerBusy !== null ||
                  Boolean(ledgerStats?.retentionLockedByEnv || envLocks.EMAIL_LEDGER_RETENTION_DAYS)
                }
                className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                {ledgerBusy === 'save' ? 'Speichere…' : 'Speicherfrist speichern'}
              </button>
              <button
                type="button"
                disabled={
                  !canManageSettings ||
                  ledgerBusy !== null ||
                  (ledgerStats?.retentionDays ?? 0) === 0
                }
                onClick={() => void handlePurgeEmailLedger()}
                title={
                  (ledgerStats?.retentionDays ?? 0) === 0
                    ? 'Bei „Für immer“ werden keine Einträge gelöscht'
                    : 'Jetzt alle abgelaufenen Merklisten- & Protokolleinträge entfernen'
                }
                className="px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-100 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {ledgerBusy === 'purge'
                  ? 'Bereinige…'
                  : 'Abgelaufene Einträge jetzt bereinigen'}
              </button>
            </div>
          </form>

          {/* 2. MariaDB einfach konfigurieren */}
          <form
            onSubmit={(e) => void handleSaveMariaDbConfig(e, false)}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5"
          >
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Server className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                MariaDB-Verbindung konfigurieren
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Host, Port, Datenbankname und Benutzer werden lokal in{' '}
                <code className="font-mono">data/db-config.json</code> gespeichert. Werte aus
                Server-Umgebungsvariablen haben stets Vorrang und sind schreibgeschützt.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-6 gap-4">
              <div className="sm:col-span-3">
                <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                  <span>MariaDB-Host / IP</span>
                  {dbEnvLocks?.MARIADB_HOST && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400">
                      <Lock className="w-3 h-3" /> ENV
                    </span>
                  )}
                </label>
                <input
                  type="text"
                  required
                  disabled={!canManageSettings || Boolean(dbEnvLocks?.MARIADB_HOST)}
                  readOnly={Boolean(dbEnvLocks?.MARIADB_HOST)}
                  value={mariaHost}
                  onChange={(e) => setMariaHost(e.target.value)}
                  placeholder="127.0.0.1 oder db.intern.local"
                  className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                    dbEnvLocks?.MARIADB_HOST
                      ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                      : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                  }`}
                />
              </div>
              <div className="sm:col-span-1">
                <label className="flex items-center justify-between gap-1 text-xs text-slate-600 dark:text-slate-400 mb-1">
                  <span>Port</span>
                  {dbEnvLocks?.MARIADB_PORT && (
                    <Lock className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                  )}
                </label>
                <input
                  type="number"
                  min={1}
                  max={65535}
                  required
                  disabled={!canManageSettings || Boolean(dbEnvLocks?.MARIADB_PORT)}
                  readOnly={Boolean(dbEnvLocks?.MARIADB_PORT)}
                  value={mariaPort}
                  onChange={(e) => setMariaPort(e.target.value)}
                  className={`w-full px-3 py-2 text-sm font-mono tabular-nums border rounded-lg ${
                    dbEnvLocks?.MARIADB_PORT
                      ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                      : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                  }`}
                />
              </div>
              <div className="sm:col-span-2">
                <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                  <span>Datenbankname</span>
                  {dbEnvLocks?.MARIADB_DATABASE && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400">
                      <Lock className="w-3 h-3" /> ENV
                    </span>
                  )}
                </label>
                <input
                  type="text"
                  required
                  disabled={!canManageSettings || Boolean(dbEnvLocks?.MARIADB_DATABASE)}
                  readOnly={Boolean(dbEnvLocks?.MARIADB_DATABASE)}
                  value={mariaDatabase}
                  onChange={(e) => setMariaDatabase(e.target.value)}
                  placeholder="archivium"
                  className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                    dbEnvLocks?.MARIADB_DATABASE
                      ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                      : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                  }`}
                />
              </div>
              <div className="sm:col-span-3">
                <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                  <span>Benutzername</span>
                  {dbEnvLocks?.MARIADB_USER && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400">
                      <Lock className="w-3 h-3" /> ENV
                    </span>
                  )}
                </label>
                <input
                  type="text"
                  required
                  disabled={!canManageSettings || Boolean(dbEnvLocks?.MARIADB_USER)}
                  readOnly={Boolean(dbEnvLocks?.MARIADB_USER)}
                  value={mariaUser}
                  onChange={(e) => setMariaUser(e.target.value)}
                  placeholder="archivium"
                  className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                    dbEnvLocks?.MARIADB_USER
                      ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                      : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                  }`}
                />
              </div>
              <div className="sm:col-span-3">
                <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                  <span>
                    Laufzeit-Passwort{' '}
                    {!dbEnvLocks?.MARIADB_PASSWORD && (
                      <span className="text-slate-400">
                        {systemSettings?.db?.mariadbPasswordSet
                          ? '(leer lassen zum Beibehalten)'
                          : '(nur im Arbeitsspeicher)'}
                      </span>
                    )}
                  </span>
                  {dbEnvLocks?.MARIADB_PASSWORD && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400">
                      <Lock className="w-3 h-3" /> ENV · Schreibgeschützt
                    </span>
                  )}
                </label>
                <input
                  type="password"
                  disabled={!canManageSettings || Boolean(dbEnvLocks?.MARIADB_PASSWORD)}
                  readOnly={Boolean(dbEnvLocks?.MARIADB_PASSWORD)}
                  value={mariaPassword}
                  onChange={(e) => setMariaPassword(e.target.value)}
                  placeholder={
                    dbEnvLocks?.MARIADB_PASSWORD
                      ? 'Durch MARIADB_PASSWORD (ENV) gesetzt'
                      : '••••••••'
                  }
                  autoComplete="new-password"
                  className={`w-full px-3 py-2 text-sm border rounded-lg ${
                    dbEnvLocks?.MARIADB_PASSWORD
                      ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                      : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                  }`}
                />
              </div>
            </div>

            <label
              className={`flex items-center gap-2.5 text-xs text-slate-700 dark:text-slate-300 w-fit ${
                dbEnvLocks?.MARIADB_SSL ? 'cursor-not-allowed opacity-75' : 'cursor-pointer'
              }`}
            >
              <input
                type="checkbox"
                disabled={!canManageSettings || Boolean(dbEnvLocks?.MARIADB_SSL)}
                checked={mariaSsl}
                onChange={(e) => setMariaSsl(e.target.checked)}
                className="rounded border-slate-300 text-teal-700"
              />
              <span>TLS / SSL-Verschlüsselung für MariaDB-Verbindung erzwingen</span>
              {dbEnvLocks?.MARIADB_SSL && (
                <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400">
                  <Lock className="w-3 h-3" /> ENV
                </span>
              )}
            </label>

            {mariaTestResult && (
              <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <p className="font-medium text-emerald-700 dark:text-emerald-400">
                    Verbindung erfolgreich · Server {mariaTestResult.version} ·{' '}
                    <span className="font-mono tabular-nums">{mariaTestResult.latencyMs} ms</span>
                  </p>
                  <p className="text-slate-500 font-mono tabular-nums">
                    Datenbank: {mariaTestResult.databaseExists ? 'vorhanden' : 'wird erstellt'} ·
                    Tabellen: {mariaTestResult.existingTables.length} · Benutzer:{' '}
                    {mariaTestResult.userCount}
                  </p>
                </div>
              </div>
            )}

            {canManageSettings && (
              <div className="flex flex-wrap items-center gap-3 pt-2">
                <button
                  type="button"
                  disabled={dbBusy !== null}
                  onClick={() => void handleTestMariaDb()}
                  className="px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-100 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                >
                  {dbBusy === 'test' ? 'Prüfe Verbindung…' : 'Verbindung testen'}
                </button>
                <button
                  type="submit"
                  disabled={dbBusy !== null}
                  className="px-3.5 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                >
                  {dbBusy === 'save' ? 'Speichere…' : 'Konfiguration speichern'}
                </button>
                <button
                  type="button"
                  disabled={dbBusy !== null}
                  onClick={(e) => void handleSaveMariaDbConfig(e, true)}
                  className="px-3.5 py-2 text-xs font-medium text-teal-800 dark:text-teal-300 border border-teal-300 dark:border-teal-800 hover:bg-teal-50 dark:hover:bg-teal-950/40 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                >
                  Speichern &amp; sofort umschalten
                </button>
              </div>
            )}

            <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Server-Umgebungsvariablen für dauerhafte MariaDB-Nutzung (.env / Secrets)
                </p>
                <button
                  type="button"
                  onClick={() => void handleCopyEnvSnippet()}
                  className="text-xs text-teal-700 dark:text-teal-400 hover:underline flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <Copy className="w-3.5 h-3.5" />
                  {envCopied ? 'Kopiert' : 'Vorlage kopieren'}
                </button>
              </div>
              <pre className="text-xs font-mono text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 overflow-x-auto leading-relaxed">
{`DB_DRIVER=mariadb
MARIADB_HOST=${mariaHost.trim() || '127.0.0.1'}
MARIADB_PORT=${Number(mariaPort) || 3306}
MARIADB_USER=${mariaUser.trim() || 'archivium'}
MARIADB_PASSWORD=<sicheres-passwort>
MARIADB_DATABASE=${mariaDatabase.trim() || 'archivium'}${mariaSsl ? '\nMARIADB_SSL=true' : ''}`}
              </pre>
            </div>
          </form>

          {/* 3. Bidirektionale Live-Konvertierung SQLite ↔ MariaDB */}
          <form
            onSubmit={handleConvertDatabase}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5"
          >
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <ArrowLeftRight className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                Bidirektionale Live-Konvertierung (SQLite ↔ MariaDB)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Überträgt alle 15 Archivium-Tabellen (Benutzer, Gruppen, Berechtigungen, Dokumente,
                OCR-Texte, Embeddings, Termine, 2FA/Passkeys, SSO &amp; aktive Sitzungen) inkl.
                Fremdschlüssel-Reihenfolge und automatischem SQLite-Backup vor dem Schreiben.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                disabled={!canManageSettings}
                onClick={() => setConvertDirection('sqlite_to_mariadb')}
                className={`p-4 rounded-lg border text-left transition-colors cursor-pointer ${
                  convertDirection === 'sqlite_to_mariadb'
                    ? 'border-teal-700 dark:border-teal-500 bg-teal-50/60 dark:bg-teal-950/30'
                    : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                }`}
              >
                <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 font-mono">
                  SQLite → MariaDB
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Lokale SQLite-Datei vollständig in die konfigurierte MariaDB-Datenbank migrieren.
                </p>
              </button>
              <button
                type="button"
                disabled={!canManageSettings}
                onClick={() => setConvertDirection('mariadb_to_sqlite')}
                className={`p-4 rounded-lg border text-left transition-colors cursor-pointer ${
                  convertDirection === 'mariadb_to_sqlite'
                    ? 'border-teal-700 dark:border-teal-500 bg-teal-50/60 dark:bg-teal-950/30'
                    : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                }`}
              >
                <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 font-mono">
                  MariaDB → SQLite
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  MariaDB-Datenbestand zurück in eine lokale SQLite-Datei konvertieren (inkl.
                  Sicherungskopie).
                </p>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
              <div>
                <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                  {convertDirection === 'sqlite_to_mariadb'
                    ? 'SQLite-Quelldatei (in ./data/)'
                    : 'SQLite-Zieldatei (in ./data/)'}
                </label>
                <input
                  type="text"
                  disabled={!canManageSettings}
                  value={targetSqliteFilename}
                  onChange={(e) => setTargetSqliteFilename(e.target.value)}
                  placeholder="archivium.db"
                  className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                />
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                MariaDB-Endpunkt:{' '}
                <span className="font-mono text-slate-800 dark:text-slate-200">
                  {mariaUser.trim() || 'archivium'}@{mariaHost.trim() || '127.0.0.1'}:
                  {Number(mariaPort) || 3306}/{mariaDatabase.trim() || 'archivium'}
                </span>
              </div>
            </div>

            <div className="space-y-2.5 text-xs">
              <label className="flex items-center gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!canManageSettings}
                  checked={truncateTarget}
                  onChange={(e) => setTruncateTarget(e.target.checked)}
                  className="rounded border-slate-300 text-teal-700"
                />
                <span className="text-slate-700 dark:text-slate-300">
                  Zieldatenbank vor der Übertragung bereinigen (empfohlen für saubere 1:1-Kopie)
                </span>
              </label>
              <label className="flex items-center gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!canManageSettings}
                  checked={switchAfterConvert}
                  onChange={(e) => setSwitchAfterConvert(e.target.checked)}
                  className="rounded border-slate-300 text-teal-700"
                />
                <span className="text-slate-700 dark:text-slate-300">
                  Nach erfolgreicher Konvertierung automatisch auf den Ziel-Treiber umschalten
                </span>
              </label>
            </div>

            {canManageSettings && (
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="submit"
                  disabled={dbBusy !== null}
                  className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap cursor-pointer"
                >
                  <ArrowLeftRight className="w-3.5 h-3.5" />
                  {dbBusy === 'convert'
                    ? 'Konvertierung läuft…'
                    : convertDirection === 'sqlite_to_mariadb'
                      ? 'Jetzt live von SQLite → MariaDB konvertieren'
                      : 'Jetzt live von MariaDB → SQLite konvertieren'}
                </button>
              </div>
            )}

            {conversionReport && (
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <p className="font-semibold text-slate-900 dark:text-slate-100">
                    Prüfbericht:{' '}
                    {conversionReport.direction === 'sqlite_to_mariadb'
                      ? 'SQLite → MariaDB'
                      : 'MariaDB → SQLite'}
                  </p>
                  <p className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                    Gesamt: {conversionReport.totalRowsMigrated} Zeilen ·{' '}
                    {conversionReport.durationMs} ms
                    {conversionReport.backupFile
                      ? ` · Backup: ${conversionReport.backupFile}`
                      : ''}
                  </p>
                </div>
                <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="py-2 px-3 font-medium">Tabelle</th>
                        <th className="py-2 px-3 font-medium text-right">Quelle</th>
                        <th className="py-2 px-3 font-medium text-right">Übertragen</th>
                        <th className="py-2 px-3 font-medium text-right">Ziel</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800 font-mono tabular-nums">
                      {conversionReport.tables.map((row) => (
                        <tr key={row.table}>
                          <td className="py-1.5 px-3 text-slate-800 dark:text-slate-200">
                            {row.table}
                          </td>
                          <td className="py-1.5 px-3 text-right text-slate-600 dark:text-slate-400">
                            {row.sourceRows}
                          </td>
                          <td className="py-1.5 px-3 text-right text-teal-700 dark:text-teal-400">
                            {row.migratedRows}
                          </td>
                          <td className="py-1.5 px-3 text-right text-slate-800 dark:text-slate-200">
                            {row.targetRows}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </form>

          {/* 4. Offline-SQL-Migrationsexporte & Rust-Starter */}
          {canManageSettings && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Offline-SQL-Exporte &amp; Rust-Backend-Referenz
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Für Air-Gap-Migrationen oder externe Datenbankserver ohne direkten Netzwerkzugriff
                  können vollständige SQL-Dumps in beide Richtungen heruntergeladen werden.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() =>
                    void handleDownloadExport(
                      '/api/v1/system/export/mariadb-dump',
                      'archivium-sqlite-zu-mariadb.sql'
                    )
                  }
                  className="px-3.5 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Dump: SQLite → MariaDB (.sql)
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void handleDownloadExport(
                      '/api/v1/system/export/sqlite-dump',
                      'archivium-mariadb-zu-sqlite.sql'
                    )
                  }
                  className="px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Dump: MariaDB → SQLite (.sql)
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void handleDownloadExport(
                      '/api/v1/system/export/mariadb-schema',
                      'archivium-mariadb-schema.sql'
                    )
                  }
                  className="px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  MariaDB-Schema (.sql)
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void handleDownloadExport(
                      '/api/v1/system/export/rust-starter',
                      'archivium-rust-axum-starter.txt'
                    )
                  }
                  className="px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Rust / Axum + SQLx Starter
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {section === 'storage' && canManageSettings && (
        <div className="space-y-6">
          {/* 1. Aktiver Dateispeicher & AES-256 Status */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <HardDrive className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                  Dateispeicher &amp; AES-256-GCM Verschlüsselung
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-2xl">
                  Wählen Sie, ob hochgeladene Originaldateien und durchsuchbare Archiv-PDFs lokal
                  gespeichert oder clientseitig mit <strong className="font-medium text-slate-700 dark:text-slate-200">AES-256-GCM</strong>{' '}
                  verschlüsselt auf <strong className="font-medium text-slate-700 dark:text-slate-200">Hetzner Object Storage, MinIO, S3</strong> oder{' '}
                  <strong className="font-medium text-slate-700 dark:text-slate-200">WebDAV</strong> (Nextcloud / Storage Box) abgelegt werden.
                </p>
              </div>
              <div className="text-right shrink-0">
                <p className="text-[11px] text-slate-500">Aktiver Speicher</p>
                <p className="font-mono text-sm font-semibold text-teal-700 dark:text-teal-400">
                  {storageStatus?.activeDriver === 's3'
                    ? 'S3 / Hetzner / MinIO'
                    : storageStatus?.activeDriver === 'webdav'
                      ? 'WebDAV'
                      : 'Lokale Festplatte'}
                </p>
              </div>
            </div>

            <dl className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-4 border-t border-slate-200 dark:border-slate-800 text-xs">
              <div>
                <dt className="text-slate-500">AES-256-GCM Schlüsselstatus (ENV)</dt>
                <dd
                  className={`font-medium mt-1 flex items-center gap-1.5 ${
                    storageStatus?.hasEncryptionKey
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-amber-700 dark:text-amber-400'
                  }`}
                >
                  {storageStatus?.hasEncryptionKey ? (
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  )}
                  {storageStatus?.hasEncryptionKey
                    ? 'Gesetzt über Server-ENV (STORAGE_ENCRYPTION_KEY)'
                    : storageStatus?.encryptionKeyFromEnv
                      ? 'STORAGE_ENCRYPTION_KEY in ENV ist ungültig'
                      : 'Fehlt: STORAGE_ENCRYPTION_KEY nicht gesetzt'}
                </dd>
                <dd className="text-[11px] text-slate-500 font-mono mt-0.5">
                  {storageStatus?.encryptionKeyFingerprint
                    ? `Fingerabdruck: ${storageStatus.encryptionKeyFingerprint} · HKDF + 96-Bit-IV`
                    : 'Für S3/WebDAV zwingend in .env / Docker eintragen'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Lokaler Datenbestand (./data/)</dt>
                <dd className="font-mono text-slate-900 dark:text-slate-100 mt-1 tabular-nums">
                  {(storageStatus?.localStats.uploadsCount ?? 0).toLocaleString('de-DE')} Originale ·{' '}
                  {(storageStatus?.localStats.archivesCount ?? 0).toLocaleString('de-DE')} Archiv-PDFs
                </dd>
                <dd className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5">
                  Belegt lokal: {formatBytes(storageStatus?.localStats.totalBytes ?? 0)}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Verschlüsselung &amp; Metadaten-Schutz</dt>
                <dd className="font-mono text-slate-900 dark:text-slate-100 mt-1">
                  AES-256-GCM + Anonyme Namen
                </dd>
                <dd className="text-[11px] text-slate-500 mt-0.5">
                  Ablage als <code className="font-mono">objects/&lt;hmac&gt;.bin</code> — kein
                  Rückschluss auf Dateityp, Endung oder Namen
                </dd>
              </div>
            </dl>
          </div>

          {/* 2. Speicherziel & Verschlüsselung konfigurieren */}
          <form
            onSubmit={(e) => void handleSaveStorage(e, false)}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5"
          >
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Speicherziel auswählen &amp; konfigurieren
                </h3>
                {storageEnvLocks?.STORAGE_DRIVER && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                    <Lock className="w-3 h-3" /> STORAGE_DRIVER durch ENV vorgegeben
                  </span>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-3">
                {(
                  [
                    {
                      id: 'local' as const,
                      title: 'Lokale Festplatte',
                      desc: 'Speicherung im lokalen Volume ./data/uploads & ./data/archives.',
                    },
                    {
                      id: 's3' as const,
                      title: 'S3 / Hetzner / MinIO',
                      desc: 'AWS SigV4 Objektspeicher mit verpflichtender AES-256-GCM Verschlüsselung.',
                    },
                    {
                      id: 'webdav' as const,
                      title: 'WebDAV / Nextcloud',
                      desc: 'Nextcloud, Hetzner Storage Box & WebDAV mit AES-256-GCM Verschlüsselung.',
                    },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={Boolean(storageEnvLocks?.STORAGE_DRIVER)}
                    onClick={() => {
                      setStorageDriver(opt.id);
                      setStorageTestResult(null);
                    }}
                    className={`p-4 rounded-lg border text-left transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                      storageDriver === opt.id
                        ? 'border-teal-700 dark:border-teal-500 bg-teal-50/60 dark:bg-teal-950/30'
                        : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {opt.title}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                      {opt.desc}
                    </p>
                  </button>
                ))}
              </div>
            </div>

            {/* AES-256 Master-Schlüssel Status (ausschließlich über Umgebungsvariable) */}
            {storageDriver !== 'local' && (
              storageStatus?.hasEncryptionKey ? (
                <div className="p-4 rounded-lg bg-emerald-50/60 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <ShieldCheck className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
                    <div>
                      <h4 className="text-xs font-semibold text-emerald-900 dark:text-emerald-200">
                        Umgebungsvariable <code className="font-mono">STORAGE_ENCRYPTION_KEY</code> ist aktiv
                      </h4>
                      <p className="text-[11px] text-emerald-800/90 dark:text-emerald-300/90 mt-0.5">
                        Der AES-256-GCM Master-Schlüssel wird direkt aus der Server-Umgebung geladen
                        und bleibt nach jedem Neustart automatisch erhalten.
                      </p>
                    </div>
                  </div>
                  <span className="text-[11px] font-mono text-emerald-800 dark:text-emerald-300 shrink-0">
                    Fingerabdruck: {storageStatus.encryptionKeyFingerprint}
                  </span>
                </div>
              ) : (
                <div className="p-4 rounded-lg bg-amber-50/80 dark:bg-amber-950/35 border border-amber-300 dark:border-amber-800 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                      <div>
                        <h4 className="text-xs font-semibold text-amber-950 dark:text-amber-200">
                          {storageStatus?.encryptionKeyFromEnv
                            ? 'Umgebungsvariable STORAGE_ENCRYPTION_KEY ist ungültig'
                            : 'Umgebungsvariable STORAGE_ENCRYPTION_KEY fehlt'}
                        </h4>
                        <p className="text-[11px] text-amber-900/90 dark:text-amber-300/90 mt-1 leading-relaxed max-w-2xl">
                          Der AES-256-Schlüssel wird aus Sicherheitsgründen <strong>nicht</strong> im
                          Webinterface eingetragen, sondern ausschließlich über die Umgebungsvariable{' '}
                          <code className="font-mono font-semibold">STORAGE_ENCRYPTION_KEY</code>{' '}
                          geladen. Bitte ergänzen Sie die Variable (64-stelliger Hex-Schlüssel oder
                          Passphrase mit mind. 16 Zeichen) in Ihrer{' '}
                          <code className="font-mono">.env</code> bzw.{' '}
                          <code className="font-mono">docker-compose.yml</code>, starten Sie
                          Archivium neu und richten Sie den externen Speicher danach ein.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={storageBusy !== null}
                      onClick={() => void handleGenerateEncryptionKey()}
                      className="px-3 py-1.5 text-xs font-medium text-amber-950 dark:text-amber-200 bg-white/80 dark:bg-slate-900 border border-amber-300 dark:border-amber-700 hover:bg-amber-100/70 dark:hover:bg-amber-950/60 rounded-lg transition-colors whitespace-nowrap cursor-pointer flex items-center gap-1.5"
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      {storageBusy === 'keygen' ? 'Erzeuge…' : '256-Bit-Schlüssel für .env erzeugen'}
                    </button>
                  </div>

                  {generatedKeyBanner && (
                    <div className="p-3 rounded-lg bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800 space-y-1.5">
                      <p className="text-[11px] font-medium text-slate-700 dark:text-slate-300">
                        In Ihre <code className="font-mono">.env</code> / Docker-Konfiguration
                        übernehmen und zusätzlich extern (z.&nbsp;B. im Passwortmanager) sichern:
                      </p>
                      <code className="block text-xs font-mono break-all bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded px-2.5 py-1.5 text-slate-900 dark:text-slate-100 select-all">
                        STORAGE_ENCRYPTION_KEY={generatedKeyBanner}
                      </code>
                    </div>
                  )}
                </div>
              )
            )}

            {/* S3 / Hetzner Object Storage / MinIO Felder */}
            {storageDriver === 's3' && (
              <div className="space-y-4 pt-2 border-t border-slate-200 dark:border-slate-800">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    S3 / Hetzner Object Storage / MinIO Einstellungen
                  </p>
                  {!storageEnvLocks?.STORAGE_S3_ENDPOINT && (
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="text-slate-500">Schnellvorlage:</span>
                      <button
                        type="button"
                        onClick={() => applyS3Preset('fsn1')}
                        className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 cursor-pointer"
                      >
                        Hetzner Falkenstein (fsn1)
                      </button>
                      <button
                        type="button"
                        onClick={() => applyS3Preset('nbg1')}
                        className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 cursor-pointer"
                      >
                        Hetzner Nürnberg (nbg1)
                      </button>
                      <button
                        type="button"
                        onClick={() => applyS3Preset('hel1')}
                        className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 cursor-pointer"
                      >
                        Hetzner Helsinki (hel1)
                      </button>
                      <button
                        type="button"
                        onClick={() => applyS3Preset('minio')}
                        className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 cursor-pointer"
                      >
                        MinIO / Eigenes S3
                      </button>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-6 gap-4">
                  <div className="sm:col-span-4">
                    <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                      <span>S3-Endpunkt-URL</span>
                      {storageEnvLocks?.STORAGE_S3_ENDPOINT && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400">
                          <Lock className="w-3 h-3" /> ENV
                        </span>
                      )}
                    </label>
                    <input
                      type="url"
                      required
                      disabled={Boolean(storageEnvLocks?.STORAGE_S3_ENDPOINT)}
                      value={s3Endpoint}
                      onChange={(e) => setS3Endpoint(e.target.value)}
                      placeholder="https://fsn1.your-objectstorage.com"
                      className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                        storageEnvLocks?.STORAGE_S3_ENDPOINT
                          ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                          : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                      }`}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                      <span>Region</span>
                      {storageEnvLocks?.STORAGE_S3_REGION && (
                        <Lock className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                      )}
                    </label>
                    <input
                      type="text"
                      required
                      disabled={Boolean(storageEnvLocks?.STORAGE_S3_REGION)}
                      value={s3Region}
                      onChange={(e) => setS3Region(e.target.value)}
                      placeholder="fsn1"
                      className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                        storageEnvLocks?.STORAGE_S3_REGION
                          ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                          : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                      }`}
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                      <span>Bucket-Name</span>
                      {storageEnvLocks?.STORAGE_S3_BUCKET && (
                        <Lock className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                      )}
                    </label>
                    <input
                      type="text"
                      required
                      disabled={Boolean(storageEnvLocks?.STORAGE_S3_BUCKET)}
                      value={s3Bucket}
                      onChange={(e) => setS3Bucket(e.target.value)}
                      placeholder="mein-archivium-bucket"
                      className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                        storageEnvLocks?.STORAGE_S3_BUCKET
                          ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                          : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                      }`}
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                      <span>Ordner-Präfix im Bucket (optional)</span>
                      {storageEnvLocks?.STORAGE_S3_PREFIX && (
                        <Lock className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                      )}
                    </label>
                    <input
                      type="text"
                      disabled={Boolean(storageEnvLocks?.STORAGE_S3_PREFIX)}
                      value={s3Prefix}
                      onChange={(e) => setS3Prefix(e.target.value)}
                      placeholder="archivium"
                      className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                        storageEnvLocks?.STORAGE_S3_PREFIX
                          ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                          : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                      }`}
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                      <span>Access Key ID</span>
                      {storageEnvLocks?.STORAGE_S3_ACCESS_KEY && (
                        <Lock className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                      )}
                    </label>
                    <input
                      type="text"
                      required
                      disabled={Boolean(storageEnvLocks?.STORAGE_S3_ACCESS_KEY)}
                      value={s3AccessKeyId}
                      onChange={(e) => setS3AccessKeyId(e.target.value)}
                      placeholder="Hetzner / MinIO Access Key"
                      className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                        storageEnvLocks?.STORAGE_S3_ACCESS_KEY
                          ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                          : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                      }`}
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                      <span>
                        Secret Access Key{' '}
                        {!storageEnvLocks?.STORAGE_S3_SECRET_KEY && storageStatus?.s3SecretSet && (
                          <span className="text-emerald-700 dark:text-emerald-400">
                            ({storageStatus.s3SecretStoredInDb ? 'verschlüsselt in DB · ' : ''}leer lassen zum Beibehalten)
                          </span>
                        )}
                      </span>
                      {storageEnvLocks?.STORAGE_S3_SECRET_KEY && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400">
                          <Lock className="w-3 h-3" /> ENV
                        </span>
                      )}
                    </label>
                    <input
                      type="password"
                      autoComplete="new-password"
                      disabled={Boolean(storageEnvLocks?.STORAGE_S3_SECRET_KEY)}
                      value={s3SecretKey}
                      onChange={(e) => setS3SecretKey(e.target.value)}
                      placeholder={
                        storageEnvLocks?.STORAGE_S3_SECRET_KEY
                          ? 'Durch STORAGE_S3_SECRET_KEY (ENV) gesetzt'
                          : storageStatus?.s3SecretStoredInDb
                            ? '•••••••• (AES-256 verschlüsselt in DB)'
                            : '•••••••• (wird AES-256 verschlüsselt gespeichert)'
                      }
                      className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                        storageEnvLocks?.STORAGE_S3_SECRET_KEY
                          ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                          : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                      }`}
                    />
                  </div>
                </div>

                <label className="flex items-center gap-2.5 text-xs text-slate-700 dark:text-slate-300 w-fit cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={Boolean(storageEnvLocks?.STORAGE_S3_FORCE_PATH_STYLE)}
                    checked={s3ForcePathStyle}
                    onChange={(e) => setS3ForcePathStyle(e.target.checked)}
                    className="rounded border-slate-300 text-teal-700"
                  />
                  <span>
                    Path-Style URLs erzwingen (<code className="font-mono">endpoint/bucket/key</code>{' '}
                    — empfohlen für Hetzner Object Storage &amp; MinIO)
                  </span>
                </label>
              </div>
            )}

            {/* WebDAV Felder */}
            {storageDriver === 'webdav' && (
              <div className="space-y-4 pt-2 border-t border-slate-200 dark:border-slate-800">
                <div>
                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    WebDAV Einstellungen (Nextcloud, Hetzner Storage Box, Synology)
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Beispiele: Nextcloud{' '}
                    <code className="font-mono">https://cloud.beispiel.de/remote.php/dav/files/benutzer</code>{' '}
                    oder Hetzner Storage Box{' '}
                    <code className="font-mono">https://u123456.your-storagebox.de</code>
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-6 gap-4">
                  <div className="sm:col-span-4">
                    <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                      <span>WebDAV Basis-URL</span>
                      {storageEnvLocks?.STORAGE_WEBDAV_URL && (
                        <Lock className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                      )}
                    </label>
                    <input
                      type="url"
                      required
                      disabled={Boolean(storageEnvLocks?.STORAGE_WEBDAV_URL)}
                      value={webdavUrl}
                      onChange={(e) => setWebdavUrl(e.target.value)}
                      placeholder="https://cloud.beispiel.de/remote.php/dav/files/benutzer"
                      className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                        storageEnvLocks?.STORAGE_WEBDAV_URL
                          ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                          : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                      }`}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                      <span>Unterordner / Präfix</span>
                      {storageEnvLocks?.STORAGE_WEBDAV_PREFIX && (
                        <Lock className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                      )}
                    </label>
                    <input
                      type="text"
                      disabled={Boolean(storageEnvLocks?.STORAGE_WEBDAV_PREFIX)}
                      value={webdavPrefix}
                      onChange={(e) => setWebdavPrefix(e.target.value)}
                      placeholder="archivium"
                      className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                        storageEnvLocks?.STORAGE_WEBDAV_PREFIX
                          ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                          : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                      }`}
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                      <span>Benutzername</span>
                      {storageEnvLocks?.STORAGE_WEBDAV_USERNAME && (
                        <Lock className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                      )}
                    </label>
                    <input
                      type="text"
                      required
                      disabled={Boolean(storageEnvLocks?.STORAGE_WEBDAV_USERNAME)}
                      value={webdavUsername}
                      onChange={(e) => setWebdavUsername(e.target.value)}
                      placeholder="u123456 oder nextcloud-user"
                      className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                        storageEnvLocks?.STORAGE_WEBDAV_USERNAME
                          ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                          : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                      }`}
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-1">
                      <span>
                        Passwort / App-Passwort{' '}
                        {!storageEnvLocks?.STORAGE_WEBDAV_PASSWORD &&
                          storageStatus?.webdavPasswordSet && (
                            <span className="text-emerald-700 dark:text-emerald-400">
                              ({storageStatus.webdavPasswordStoredInDb ? 'verschlüsselt in DB · ' : ''}leer lassen zum Beibehalten)
                            </span>
                          )}
                      </span>
                      {storageEnvLocks?.STORAGE_WEBDAV_PASSWORD && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400">
                          <Lock className="w-3 h-3" /> ENV
                        </span>
                      )}
                    </label>
                    <input
                      type="password"
                      autoComplete="new-password"
                      disabled={Boolean(storageEnvLocks?.STORAGE_WEBDAV_PASSWORD)}
                      value={webdavPassword}
                      onChange={(e) => setWebdavPassword(e.target.value)}
                      placeholder={
                        storageEnvLocks?.STORAGE_WEBDAV_PASSWORD
                          ? 'Durch STORAGE_WEBDAV_PASSWORD (ENV) gesetzt'
                          : storageStatus?.webdavPasswordStoredInDb
                            ? '•••••••• (AES-256 verschlüsselt in DB)'
                            : '•••••••• (wird AES-256 verschlüsselt gespeichert)'
                      }
                      className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                        storageEnvLocks?.STORAGE_WEBDAV_PASSWORD
                          ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                          : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                      }`}
                    />
                  </div>
                </div>
              </div>
            )}

            {storageTestResult && (
              <div className="p-3.5 rounded-lg bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs space-y-0.5">
                <p className="font-medium text-emerald-800 dark:text-emerald-300">
                  {storageTestResult.details}
                </p>
                <p className="text-emerald-700/80 dark:text-emerald-400/80 font-mono tabular-nums">
                  Antwortzeit: {storageTestResult.latencyMs} ms · AES-256-GCM Round-Trip:{' '}
                  {storageTestResult.encryptedRoundTripVerified ? 'Verifiziert' : 'Lokal'}
                </p>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                type="button"
                disabled={
                  storageBusy !== null ||
                  (storageDriver !== 'local' && !storageStatus?.hasEncryptionKey)
                }
                onClick={() => void handleTestStorage()}
                className="px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-100 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                {storageBusy === 'test' ? 'Prüfe Verbindung & AES-256…' : 'Verbindung & AES-256 testen'}
              </button>
              <button
                type="submit"
                disabled={
                  storageBusy !== null ||
                  (storageDriver !== 'local' && !storageStatus?.hasEncryptionKey)
                }
                className="px-3.5 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                {storageBusy === 'save' ? 'Speichere…' : 'Konfiguration speichern'}
              </button>
              {storageDriver !== 'local' && (
                <button
                  type="button"
                  disabled={storageBusy !== null || !storageStatus?.hasEncryptionKey}
                  onClick={(e) => void handleSaveStorage(e, true)}
                  className="px-3.5 py-2 text-xs font-medium text-teal-800 dark:text-teal-300 border border-teal-300 dark:border-teal-800 hover:bg-teal-50 dark:hover:bg-teal-950/40 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                >
                  {storageBusy === 'activate' ? 'Prüfe & aktiviere…' : 'Prüfen & sofort aktivieren'}
                </button>
              )}
              {storageDriver !== 'local' && !storageStatus?.hasEncryptionKey && (
                <span className="text-[11px] text-amber-700 dark:text-amber-400">
                  Zuerst <code className="font-mono">STORAGE_ENCRYPTION_KEY</code> in der Server-Umgebung setzen
                </span>
              )}
            </div>

            {storageDriver !== 'local' && (
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Server-Umgebungsvariablen für dauerhaften Docker-/Produktivbetrieb (.env / Secrets)
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleCopyStorageEnvSnippet()}
                    className="text-xs text-teal-700 dark:text-teal-400 hover:underline flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    {storageEnvCopied ? 'Kopiert' : 'Vorlage kopieren'}
                  </button>
                </div>
                <pre className="text-xs font-mono text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 overflow-x-auto leading-relaxed">
                  {buildStorageEnvSnippet()}
                </pre>
              </div>
            )}
          </form>

          {/* 3. Bestehende Dokumente migrieren (Lokal ↔ S3/WebDAV) */}
          <form
            onSubmit={handleMigrateStorage}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
          >
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <ArrowLeftRight className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                Bestehende Dokumente migrieren (Lokal ↔ S3 / WebDAV)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Überträgt alle vorhandenen Originaldateien und Archiv-PDFs AES-256-GCM-verschlüsselt
                in den externen Speicher (oder entschlüsselt zurück auf die lokale Festplatte).
                Bereits existierende Objekte werden übersprungen.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                  Migrationsrichtung
                </label>
                <select
                  value={migrateDirection}
                  onChange={(e) =>
                    setMigrateDirection(e.target.value as 'local_to_remote' | 'remote_to_local')
                  }
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                >
                  <option value="local_to_remote">
                    Lokal → Externer Speicher (AES-256-GCM verschlüsseln)
                  </option>
                  <option value="remote_to_local">
                    Externer Speicher → Lokal (AES-256-GCM entschlüsseln)
                  </option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">
                  Externes Ziel / Quelle
                </label>
                <select
                  value={migrateRemoteDriver}
                  onChange={(e) => setMigrateRemoteDriver(e.target.value as 's3' | 'webdav')}
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                >
                  <option value="s3">S3 / Hetzner Object Storage / MinIO</option>
                  <option value="webdav">WebDAV / Nextcloud / Storage Box</option>
                </select>
              </div>
            </div>

            <label className="flex items-center gap-2.5 text-xs text-slate-700 dark:text-slate-300 w-fit cursor-pointer">
              <input
                type="checkbox"
                checked={migrateRemoveSource}
                onChange={(e) => setMigrateRemoveSource(e.target.checked)}
                className="rounded border-slate-300 text-teal-700"
              />
              <span>
                Quelldateien nach erfolgreicher Übertragung &amp; Prüfung entfernen (spart Speicherplatz)
              </span>
            </label>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                disabled={storageBusy !== null || !storageStatus?.hasEncryptionKey}
                className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap cursor-pointer"
              >
                <ArrowLeftRight className="w-3.5 h-3.5" />
                {storageBusy === 'migrate' ? 'Migration läuft…' : 'Dateimigration jetzt starten'}
              </button>
              {!storageStatus?.hasEncryptionKey && (
                <span className="text-[11px] text-amber-700 dark:text-amber-400">
                  Migration erfordert gesetzte Umgebungsvariable{' '}
                  <code className="font-mono">STORAGE_ENCRYPTION_KEY</code>
                </span>
              )}
            </div>

            {storageMigrationReport && (
              <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs space-y-1.5 font-mono tabular-nums">
                <p className="text-slate-900 dark:text-slate-100 font-semibold">
                  Migrationsbericht ({storageMigrationReport.durationMs} ms)
                </p>
                <p className="text-slate-600 dark:text-slate-300">
                  Geprüft: {storageMigrationReport.totalFiles} · Übertragen:{' '}
                  {storageMigrationReport.migratedFiles} · Übersprungen:{' '}
                  {storageMigrationReport.skippedExisting} · Quelle entfernt:{' '}
                  {storageMigrationReport.removedSourceFiles} · Fehler:{' '}
                  {storageMigrationReport.failedFiles} · Datenvolumen:{' '}
                  {formatBytes(storageMigrationReport.bytesTransferred)}
                </p>
                {storageMigrationReport.errors.length > 0 && (
                  <ul className="text-red-600 dark:text-red-400 space-y-0.5 pt-1">
                    {storageMigrationReport.errors.map((errLine, idx) => (
                      <li key={idx}>{errLine}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </form>
        </div>
      )}

      {section === 'local_import' && canUseLocalImport && (
        <div className="space-y-6">
          {/* Card 1: Folder Configuration & Strict Permission Audit */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <FolderInput className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                  Lokaler Ordner-Import (Admin)
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-2xl">
                  Legen Sie Dokumente lokal im Server-Import-Ordner ab, wählen Sie den gewünschten
                  Besitzer und starten Sie den Import. Alle unterstützten Dateien werden in das
                  Archiv übernommen und anschließend automatisch aus dem Import-Ordner gelöscht.
                </p>
              </div>
              <button
                type="button"
                disabled={localImportLoading || localImportRunning}
                onClick={() => void loadLocalImportStatus()}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 rounded-lg flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${localImportLoading ? 'animate-spin' : ''}`}
                />
                Ordner &amp; Rechte prüfen
              </button>
            </div>

            <form onSubmit={(e) => void saveLocalImportPath(e)} className="space-y-3">
              <div className="flex flex-col sm:flex-row gap-2.5">
                <div className="flex-1">
                  <label
                    htmlFor="local-import-dir-input"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Lokaler Import-Pfad auf dem Server
                  </label>
                  <input
                    id="local-import-dir-input"
                    type="text"
                    value={localImportPathInput}
                    onChange={(e) => setLocalImportPathInput(e.target.value)}
                    disabled={
                      localImportInspection?.envLocked ||
                      localImportSavingPath ||
                      localImportRunning
                    }
                    placeholder="./data/import"
                    className="w-full px-3 py-2 text-xs font-mono bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 disabled:opacity-60"
                  />
                </div>
                {!localImportInspection?.envLocked && (
                  <div className="flex items-end gap-2">
                    <button
                      type="submit"
                      disabled={localImportSavingPath || localImportRunning}
                      className="px-3.5 py-2 text-xs font-medium text-white bg-slate-800 hover:bg-slate-900 dark:bg-slate-700 dark:hover:bg-slate-600 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                    >
                      {localImportSavingPath ? 'Speichert…' : 'Pfad speichern'}
                    </button>
                    {localImportInspection &&
                      localImportInspection.resolvedPath !==
                        localImportInspection.defaultPath && (
                        <button
                          type="button"
                          disabled={localImportSavingPath || localImportRunning}
                          onClick={(e) => void saveLocalImportPath(e, '')}
                          className="px-3 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                        >
                          Standard
                        </button>
                      )}
                  </div>
                )}
              </div>

              {localImportInspection && (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                  <span>
                    Aufgelöster Pfad:{' '}
                    <code className="font-mono text-slate-700 dark:text-slate-300">
                      {localImportInspection.resolvedPath}
                    </code>
                  </span>
                  {localImportInspection.envLocked && (
                    <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-medium">
                      <Lock className="w-3 h-3" /> Durch ENV{' '}
                      <code className="font-mono">LOCAL_IMPORT_DIR</code> festgelegt
                    </span>
                  )}
                </div>
              )}
            </form>

            {/* Strict Permission Status Banner */}
            {localImportInspection && !localImportInspection.permissionsOk && (
              <div className="p-4 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-300 dark:border-red-800 space-y-2.5">
                <div className="flex items-start gap-2.5">
                  <ShieldAlert className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                  <div className="space-y-1.5 flex-1">
                    <h4 className="text-xs font-semibold text-red-900 dark:text-red-200">
                      Import blockiert — Dateisystem-Berechtigungen nicht ausreichend
                    </h4>
                    <p className="text-xs text-red-800 dark:text-red-300">
                      Es wurden Berechtigungs- oder Sicherheitsprobleme im Import-Ordner erkannt.
                      Der Import ist gesperrt, damit keine Dateien halb importiert oder ohne
                      Löschmöglichkeit zurückbleiben. Bitte korrigieren Sie die Rechte auf dem
                      Server und prüfen Sie den Ordner erneut.
                    </p>
                    <ul className="list-disc pl-4 space-y-1 text-xs text-red-800 dark:text-red-200">
                      {localImportInspection.permissionErrors.map((permErr, idx) => (
                        <li key={idx}>{permErr}</li>
                      ))}
                    </ul>
                    <div className="pt-2 border-t border-red-200 dark:border-red-900/70 flex flex-wrap gap-x-4 gap-y-1 text-[11px] font-mono text-red-700 dark:text-red-300 tabular-nums">
                      <span>Modus: {localImportInspection.dirModeOctal ?? '—'}</span>
                      <span>
                        Ordner UID:GID:{' '}
                        {localImportInspection.dirUid !== null
                          ? `${localImportInspection.dirUid}:${localImportInspection.dirGid}`
                          : '—'}
                      </span>
                      <span>
                        Server-Prozess UID:GID:{' '}
                        {localImportInspection.processUid !== null
                          ? `${localImportInspection.processUid}:${localImportInspection.processGid}`
                          : '—'}
                      </span>
                      <span>
                        R/W/X:{' '}
                        {`${localImportInspection.dirReadable ? 'r' : '-'}${
                          localImportInspection.dirWritable ? 'w' : '-'
                        }${localImportInspection.dirExecutable ? 'x' : '-'}`}
                      </span>
                      <span>
                        Schreib-/Löschtest:{' '}
                        {localImportInspection.writeDeleteProbeOk ? 'OK' : 'Fehlgeschlagen'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {localImportInspection && localImportInspection.permissionsOk && (
              <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs text-emerald-900 dark:text-emerald-200 font-medium">
                  <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span>
                    Ordner- und Dateiberechtigungen vollständig geprüft (Lesen, Schreiben &amp;
                    Löschen verifiziert)
                  </span>
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] font-mono text-emerald-800 dark:text-emerald-300 tabular-nums">
                  <span>Modus: {localImportInspection.dirModeOctal ?? '—'}</span>
                  {localImportInspection.dirUid !== null && (
                    <span>
                      UID:GID {localImportInspection.dirUid}:{localImportInspection.dirGid}
                    </span>
                  )}
                </div>
              </div>
            )}

            {localImportInspection && localImportInspection.warnings.length > 0 && (
              <div className="p-3.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 space-y-1">
                <p className="text-xs font-medium text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                  Hinweise zum Ordnerinhalt
                </p>
                <ul className="list-disc pl-5 text-xs text-amber-800 dark:text-amber-300 space-y-0.5">
                  {localImportInspection.warnings.map((w, idx) => (
                    <li key={idx}>{w}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {/* Card 2: Owner Assignment & Import Trigger */}
          <form
            onSubmit={(e) => void runLocalImport(e)}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
          >
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <UserCheck className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                Besitzer festlegen &amp; Import ausführen
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Alle importierbaren Dateien werden dem gewählten Benutzer zugeordnet, in die
                Verarbeitungspipeline eingereiht und nach erfolgreichem Speichern im Import-Ordner
                gelöscht.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-end">
              <div>
                <label
                  htmlFor="local-import-owner"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Dokument-Besitzer
                </label>
                <select
                  id="local-import-owner"
                  value={localImportOwnerId}
                  onChange={(e) => setLocalImportOwnerId(e.target.value)}
                  disabled={localImportRunning || activeUsers.length === 0}
                  className="w-full px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                >
                  {activeUsers.length === 0 ? (
                    <option value="">Keine aktiven Benutzer verfügbar</option>
                  ) : (
                    activeUsers.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.display_name} (@{u.username})
                      </option>
                    ))
                  )}
                </select>
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 py-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={localImportRunAi}
                  onChange={(e) => setLocalImportRunAi(e.target.checked)}
                  disabled={localImportRunning}
                  className="rounded border-slate-300 text-teal-700"
                />
                <span>KI-Kategorisierung, Termine &amp; OCR automatisch ausführen</span>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="submit"
                disabled={
                  localImportRunning ||
                  localImportLoading ||
                  !localImportInspection?.permissionsOk ||
                  (localImportInspection?.importableCount ?? 0) === 0 ||
                  !localImportOwnerId
                }
                className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap cursor-pointer"
              >
                <FolderInput className="w-3.5 h-3.5" />
                {localImportRunning
                  ? 'Importiert & löscht Quelldateien…'
                  : `Import starten & Quelldateien löschen (${
                      localImportInspection?.importableCount ?? 0
                    })`}
              </button>
              {localImportInspection && !localImportInspection.permissionsOk && (
                <span className="text-xs text-red-600 dark:text-red-400 font-medium">
                  Import gesperrt — bitte zuerst die Berechtigungsfehler oben beheben.
                </span>
              )}
              {localImportInspection &&
                localImportInspection.permissionsOk &&
                localImportInspection.importableCount === 0 && (
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    Derzeit keine importierbaren Dateien im Ordner vorhanden.
                  </span>
                )}
            </div>

            {localImportResult && (
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold text-slate-900 dark:text-slate-100">
                    Import-Bericht für {localImportResult.owner.displayName} (@
                    {localImportResult.owner.username})
                  </p>
                  <span className="font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-300">
                    Importiert: {localImportResult.importedCount} · Gelöscht:{' '}
                    {localImportResult.deletedCount} · Übersprungen:{' '}
                    {localImportResult.skippedCount}
                  </span>
                </div>

                {localImportResult.imported.length > 0 && (
                  <ul className="space-y-1 text-slate-700 dark:text-slate-300">
                    {localImportResult.imported.map((item) => (
                      <li
                        key={item.id}
                        className="flex flex-wrap items-center justify-between gap-2 py-1 border-t border-slate-200/70 dark:border-slate-800/70"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <span className="font-mono text-[11px] text-teal-700 dark:text-teal-400 shrink-0">
                            {item.asn}
                          </span>
                          <span className="truncate">{item.originalFilename}</span>
                        </span>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">
                          {item.deletedSource
                            ? 'Quelldatei gelöscht'
                            : 'Quelldatei noch vorhanden'}
                          {item.pdfPasswordRequired ? ' · PDF passwortgeschützt' : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}

                {localImportResult.errors.length > 0 && (
                  <ul className="list-disc pl-4 space-y-0.5 text-red-600 dark:text-red-400 pt-1">
                    {localImportResult.errors.map((errLine, idx) => (
                      <li key={idx}>{errLine}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </form>

          {/* Card 3: Preview of Files Currently in Import Folder */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="px-6 py-3.5 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-semibold tracking-wide text-slate-700 dark:text-slate-300 uppercase flex items-center gap-2">
                <FileText className="w-3.5 h-3.5 text-slate-500" />
                Dateien im Import-Ordner
              </h4>
              <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {localImportInspection
                  ? `${localImportInspection.importableCount} importierbar / ${localImportInspection.files.length} gesamt${
                      localImportInspection.subdirectoriesScanned > 0
                        ? ` · ${localImportInspection.subdirectoriesScanned} Unterordner`
                        : ''
                    }`
                  : '—'}
              </span>
            </div>

            {!localImportInspection || localImportInspection.files.length === 0 ? (
              <div className="px-6 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                {localImportLoading
                  ? 'Import-Ordner wird geprüft…'
                  : 'Keine Dateien im Import-Ordner (inkl. Unterordnern) gefunden. Legen Sie PDF-, Bild- oder Textdateien im angegebenen Verzeichnis ab und klicken Sie auf „Ordner & Rechte prüfen“.'}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 bg-slate-50/60 dark:bg-slate-950/40">
                      <th className="py-2.5 px-6 font-medium">Dateiname</th>
                      <th className="py-2.5 px-4 font-medium">Größe</th>
                      <th className="py-2.5 px-4 font-medium">Rechte / UID:GID</th>
                      <th className="py-2.5 px-6 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                    {localImportInspection.files.map((file) => {
                      const hasPermIssue = file.isSymlink || file.permissionIssues.length > 0;
                      const isReady =
                        !hasPermIssue &&
                        file.supported &&
                        !file.oversized &&
                        file.size > 0 &&
                        file.readable &&
                        file.deletable;
                      return (
                        <tr
                          key={file.name}
                          className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30"
                        >
                          <td className="py-2.5 px-6 font-mono text-slate-900 dark:text-slate-100 break-all">
                            {file.name}
                          </td>
                          <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            {formatBytes(file.size)}
                          </td>
                          <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            {file.modeOctal} · {file.uid}:{file.gid}
                          </td>
                          <td className="py-2.5 px-6">
                            {hasPermIssue ? (
                              <span className="text-red-600 dark:text-red-400 font-medium">
                                {file.permissionIssues.join(' ') || 'Berechtigungsfehler'}
                              </span>
                            ) : !file.supported ? (
                              <span className="text-slate-500 dark:text-slate-400">
                                Nicht unterstützter Dateityp (bleibt liegen)
                              </span>
                            ) : file.oversized ? (
                              <span className="text-amber-700 dark:text-amber-400">
                                Überschreitet Größenlimit (bleibt liegen)
                              </span>
                            ) : file.size === 0 ? (
                              <span className="text-amber-700 dark:text-amber-400">
                                Leere Datei (wird übersprungen)
                              </span>
                            ) : isReady ? (
                              <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                                Bereit zum Import &amp; Löschen
                              </span>
                            ) : (
                              <span className="text-red-600 dark:text-red-400">
                                Nicht importierbar
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {section === 'variables' && canManageSettings && (
        <form onSubmit={saveSystemVariables} className="space-y-6">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Sliders className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                  Systemvariablen &amp; Umgebungsvariablen-Priorität
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-2xl">
                  Hier können Administratoren alle konfigurierbaren Systemvariablen zentral
                  verwalten. Ist eine Variable über die Server-Umgebung (<code className="font-mono">ENV</code>)
                  gesetzt, hat die Umgebungsvariable stets Vorrang und das entsprechende Feld wird
                  automatisch schreibgeschützt.
                </p>
              </div>
              <button
                type="button"
                disabled={varsLoading}
                onClick={() => void loadSystemVariables()}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${varsLoading ? 'animate-spin' : ''}`} />
                Aktualisieren
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 pt-2 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400">
              <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-medium">
                <Lock className="w-3 h-3" /> ENV · Schreibgeschützt (höchste Priorität)
              </span>
              <span>·</span>
              <span className="text-teal-700 dark:text-teal-400 font-medium">
                Systemvariable (Admin-konfigurierbar)
              </span>
              <span>·</span>
              <span>Standardwert (Fallback)</span>
            </div>
          </div>

          {(
            [
              ['app', 'Anwendung & Endpunkte'],
              ['database', 'Datenbank (SQLite & MariaDB)'],
              ['ai_ocr', 'KI & OCR-Konfiguration'],
              ['secrets', 'API-Schlüssel, Passwörter (AES-256 verschlüsselt) & Master-Keys (ENV)'],
            ] as const
          ).map(([catKey, catTitle]) => {
            const items = systemVariables.filter((v) => v.category === catKey);
            if (items.length === 0) return null;
            return (
              <div
                key={catKey}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden"
              >
                <div className="px-6 py-3.5 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <h4 className="text-xs font-semibold tracking-wide text-slate-700 dark:text-slate-300 uppercase">
                    {catTitle}
                  </h4>
                  <span className="text-[11px] font-mono tabular-nums text-slate-500">
                    {items.length} Einträge
                  </span>
                </div>
                <div className="divide-y divide-slate-200 dark:divide-slate-800">
                  {items.map((item) => {
                    const isLocked = item.readOnly || item.lockedByEnv;
                    const draftValue = varDrafts[item.key] ?? item.value;
                    return (
                      <div
                        key={item.key}
                        className="px-6 py-4 grid grid-cols-1 lg:grid-cols-12 gap-4 items-center"
                      >
                        <div className="lg:col-span-6 space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                            <code className="text-xs font-mono font-semibold text-slate-900 dark:text-slate-100">
                              {item.key}
                            </code>
                            <span className="text-xs text-slate-400">·</span>
                            <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                              {item.label}
                            </span>
                          </div>
                          <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                            {item.description}
                          </p>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                            {item.lockedByEnv ? (
                              <span className="inline-flex items-center gap-1 font-medium text-amber-700 dark:text-amber-400">
                                <Lock className="w-3 h-3" />
                                Quelle: ENV (Priorität · Schreibgeschützt)
                              </span>
                            ) : item.inputType === 'server_secret_only' ? (
                              <span className="inline-flex items-center gap-1 font-medium text-slate-500 dark:text-slate-400">
                                <Lock className="w-3 h-3" />
                                Nur Server-ENV (Secret) · nicht gesetzt
                              </span>
                            ) : item.source === 'system' ? (
                              <span className="font-medium text-teal-700 dark:text-teal-400">
                                {item.inputType === 'encrypted_db_secret'
                                  ? 'Quelle: Verschlüsselt in Datenbank (AES-256-GCM)'
                                  : 'Quelle: Systemvariable (Admin)'}
                              </span>
                            ) : item.source === 'default' ? (
                              <span className="text-slate-500">
                                Quelle: Standardwert ({item.defaultValue})
                              </span>
                            ) : (
                              <span className="text-slate-400">
                                {item.inputType === 'encrypted_db_secret'
                                  ? 'Nicht gesetzt — wird AES-256-GCM verschlüsselt in der DB gespeichert'
                                  : 'Quelle: Nicht konfiguriert'}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="lg:col-span-6">
                          {item.inputType === 'server_secret_only' ? (
                            <div className="px-3.5 py-2 text-xs font-mono bg-slate-100 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-600 dark:text-slate-300 flex items-center justify-between gap-2">
                              <span className="inline-flex items-center gap-1.5">
                                <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                {item.isSet
                                  ? '•••••••• (über Server-ENV aktiv)'
                                  : 'Nicht gesetzt — bitte in Server-Secrets / .env pflegen'}
                              </span>
                            </div>
                          ) : item.inputType === 'select' && item.options ? (
                            <select
                              disabled={isLocked}
                              value={draftValue}
                              onChange={(e) =>
                                setVarDrafts((prev) => ({ ...prev, [item.key]: e.target.value }))
                              }
                              className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                                isLocked
                                  ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                                  : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                              }`}
                            >
                              {item.options.map((opt) => (
                                <option key={opt} value={opt}>
                                  {opt}
                                </option>
                              ))}
                            </select>
                          ) : item.inputType === 'boolean' ? (
                            <select
                              disabled={isLocked}
                              value={draftValue === 'true' ? 'true' : 'false'}
                              onChange={(e) =>
                                setVarDrafts((prev) => ({ ...prev, [item.key]: e.target.value }))
                              }
                              className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                                isLocked
                                  ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                                  : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                              }`}
                            >
                              <option value="false">false (Deaktiviert)</option>
                              <option value="true">true (Aktiviert)</option>
                            </select>
                          ) : item.inputType === 'runtime_secret' ||
                            item.inputType === 'encrypted_db_secret' ? (
                            <input
                              type="password"
                              disabled={isLocked}
                              readOnly={isLocked}
                              value={draftValue}
                              onChange={(e) =>
                                setVarDrafts((prev) => ({ ...prev, [item.key]: e.target.value }))
                              }
                              autoComplete="new-password"
                              placeholder={
                                isLocked
                                  ? '•••••••• (über Server-ENV gesperrt)'
                                  : item.placeholder || '••••••••'
                              }
                              className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                                isLocked
                                  ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                                  : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                              }`}
                            />
                          ) : (
                            <input
                              type={
                                item.inputType === 'number'
                                  ? 'number'
                                  : item.inputType === 'url'
                                    ? 'url'
                                    : 'text'
                              }
                              disabled={isLocked}
                              readOnly={isLocked}
                              value={draftValue}
                              onChange={(e) =>
                                setVarDrafts((prev) => ({ ...prev, [item.key]: e.target.value }))
                              }
                              placeholder={item.placeholder || item.defaultValue || ''}
                              className={`w-full px-3 py-2 text-sm font-mono border rounded-lg ${
                                isLocked
                                  ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                                  : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                              }`}
                            />
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}

          <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Schreibgeschützte ENV-Variablen werden beim Speichern automatisch unverändert
              beibehalten.
            </p>
            <button
              type="submit"
              disabled={varsSaving || varsLoading}
              className="px-4 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              {varsSaving ? 'Speichere Systemvariablen…' : 'Systemvariablen speichern'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
