export interface AuthUser {
  id: number;
  username: string;
  email: string | null;
  display_name: string;
  permissions: string[];
  direct_permissions?: string[];
  group_ids: number[];
  group_names?: string[];
  totp_enabled: boolean;
  is_active: boolean;
  assigned_mail_accounts_count?: number;
}

export interface DirectoryUser {
  id: number;
  username: string;
  email: string | null;
  display_name: string;
  is_active: boolean;
  totp_enabled?: boolean;
  permissions?: string[];
  effective_permissions?: string[];
  group_ids: number[];
  created_at?: string;
  last_login_at?: string | null;
}

export interface UserGroup {
  id: number;
  name: string;
  description: string;
  permissions: string[];
  member_ids: number[];
  created_at: string;
}

export type TaxonomyKind =
  | 'document_types'
  | 'correspondents'
  | 'tags'
  | 'calendar_categories';

export interface TagItem {
  id: number;
  name: string;
  color: string;
  usage_count?: number;
}

export interface TaxonomyItem {
  id: number;
  name: string;
  description?: string;
  match_pattern?: string;
  usage_count?: number;
}

export interface CalendarCategoryItem {
  id: number;
  name: string;
  color: string;
  description?: string;
  usage_count?: number;
}

export interface DocumentPermission {
  id?: number;
  principal_type: 'user' | 'group';
  principal_id: number;
  principal_name?: string | null;
  principal_username?: string | null;
  access_level?: 'read' | 'write' | 'admin';
  can_read: boolean;
  can_write: boolean;
  can_delete: boolean;
}

export interface DocumentAccess {
  canRead: boolean;
  canDownload: boolean;
  canWrite: boolean;
  canDelete: boolean;
  canShare: boolean;
  canChangeOwner: boolean;
  isOwner: boolean;
}

export type DocumentImportSource = 'email_body' | 'email_attachment' | 'manual';

export interface DocumentRecord {
  id: number;
  archive_serial_number: string;
  title: string;
  original_filename: string;
  stored_filename: string | null;
  mime_type: string;
  file_size: number;
  archive_filename?: string | null;
  archive_size?: number;
  checksum: string;
  owner_id: number | null;
  owner_name: string;
  owner_username?: string | null;
  owner_email: string | null;
  correspondent_id: number | null;
  correspondent_name: string | null;
  is_read?: boolean;
  read_at?: string | null;
  import_source?: DocumentImportSource;
  document_type_id: number | null;
  document_type_name: string | null;
  document_date: string | null;
  ocr_raw_text: string;
  ocr_verified_text: string;
  ocr_status: 'pending' | 'extracted' | 'ai_verified' | 'needs_review' | 'password_required';
  ocr_verification_notes: string;
  ocr_confidence: number;
  ai_summary: string;
  ai_categorized: number;
  has_embedding: boolean;
  tags: TagItem[];
  permissions: DocumentPermission[];
  access?: DocumentAccess;
  deleted_at?: string | null;
  deleted_by?: number | null;
  deleted_by_name?: string | null;
  expires_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface TrashStats {
  trashedCount: number;
  totalSizeBytes: number;
  oldestDeletedAt: string | null;
  retentionDays: number;
  retentionLockedByEnv: boolean;
  expiredCount: number;
}

export interface TrashPurgeResult {
  retentionDays: number;
  cutoffDate: string | null;
  deletedCount: number;
  freedBytes: number;
  remainingCount: number;
}

export type DuplicateMatchType = 'exact' | 'content';

export interface DuplicateGroup {
  key: string;
  matchType: DuplicateMatchType;
  checksum: string | null;
  ownerId: number | null;
  ownerName: string | null;
  fileSize: number;
  duplicateCount: number;
  reclaimableBytes: number;
  documents: DocumentRecord[];
}

export interface DuplicateSummary {
  totalGroups: number;
  exactGroupCount: number;
  contentGroupCount: number;
  exactDuplicateDocs: number;
  contentDuplicateDocs: number;
  deletableExactDuplicateDocs: number;
  reclaimableExactBytes: number;
}

export interface DuplicatesResponse {
  groups: DuplicateGroup[];
  summary: DuplicateSummary;
  canCrossUser: boolean;
  retentionDays: number;
}

export interface CalendarEventRecord {
  id: number;
  document_id: number | null;
  document_title: string | null;
  document_asn: string | null;
  owner_id: number | null;
  title: string;
  description: string;
  event_date: string;
  event_time: string | null;
  category: string;
  ai_extracted: number;
  status: 'pending_review' | 'confirmed' | 'dismissed';
  reminder_days: number;
  external_uid?: string | null;
  sync_source_id?: number | null;
  external_source_name?: string | null;
  sync_source_color?: string | null;
  created_at: string;
}

export interface CalendarSyncSource {
  id: number;
  owner_id: number;
  name: string;
  source_type: 'ics_url' | 'caldav';
  url: string;
  sync_direction: 'pull' | 'push' | 'bidirectional';
  auth_username: string;
  color: string;
  auto_sync_minutes: number;
  enabled: boolean;
  last_synced_at: string | null;
  last_sync_status: string;
  last_sync_message: string;
  last_event_count: number;
  has_password: boolean;
  password_from_env: boolean;
  password_stored_in_db?: boolean;
  password_decryption_unavailable?: boolean;
  created_at: string;
}

export interface CalendarFeedSettings {
  active: boolean;
  includeExternal: boolean;
  includePending: boolean;
  createdAt: string | null;
  lastAccessedAt: string | null;
  publicBaseUrl: string | null;
}

export type ImapSecurityMode = 'tls' | 'starttls' | 'none';
export type MailPostAction = 'mark_read' | 'none' | 'move_folder' | 'delete';

export type LockableMailField =
  | 'name'
  | 'email_address'
  | 'imap_host'
  | 'imap_port'
  | 'imap_security'
  | 'imap_username'
  | 'password'
  | 'folder'
  | 'only_unread'
  | 'sender_filter'
  | 'subject_filter'
  | 'attachment_only'
  | 'save_matching_email_as_pdf'
  | 'email_pdf_senders'
  | 'email_pdf_keywords'
  | 'post_action'
  | 'move_to_folder'
  | 'imap_tag'
  | 'skip_imap_tags'
  | 'auto_poll_minutes'
  | 'run_ai_pipeline'
  | 'default_tag_id'
  | 'enabled';

export interface EmailAccountRecord {
  id: number;
  owner_id: number;
  owner_username: string;
  owner_name: string;
  name: string;
  email_address: string;
  imap_host: string;
  imap_port: number;
  imap_security: ImapSecurityMode;
  imap_username: string;
  folder: string;
  folders?: string[];
  only_unread: boolean;
  sender_filter: string;
  subject_filter: string;
  attachment_only: boolean;
  save_matching_email_as_pdf: boolean;
  email_pdf_senders?: string;
  email_pdf_keywords: string;
  post_action: MailPostAction;
  move_to_folder: string;
  imap_tag?: string;
  skip_imap_tags?: string;
  auto_poll_minutes: number;
  run_ai_pipeline: boolean;
  default_tag_id: number | null;
  default_tag_name: string | null;
  default_tag_color: string | null;
  enabled: boolean;
  managed_by_admin: boolean;
  locked_fields: string[];
  is_fully_locked: boolean;
  is_partially_preconfigured: boolean;
  is_complete: boolean;
  created_by_admin_name?: string | null;
  can_edit: boolean;
  can_delete: boolean;
  last_polled_at: string | null;
  last_poll_status: 'idle' | 'ok' | 'error' | string;
  last_poll_message: string;
  total_imported_docs: number;
  processed_messages_count?: number;
  has_password: boolean;
  password_from_env: boolean;
  password_stored_in_db?: boolean;
  password_decryption_unavailable?: boolean;
  created_at: string;
}

export interface MailAccountBulkImportResult {
  ok: boolean;
  importedCount: number;
  errors: string[];
  accounts: EmailAccountRecord[];
}

export interface EmailImportLogRecord {
  id: number;
  account_id: number;
  account_name: string;
  owner_id: number;
  message_uid: string;
  message_subject: string;
  message_from: string;
  message_date: string | null;
  attachments_imported: number;
  document_ids: number[];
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
  selectedFolders?: ImapSelectedFolderStatus[];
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

export interface AsyncJobRecord {
  id: number;
  document_id: number | null;
  document_title: string | null;
  document_asn: string | null;
  job_type: 'ocr_extract' | 'ai_ocr_verify' | 'ai_categorize' | 'ai_embed' | 'ai_calendar_extract';
  status: 'queued' | 'running' | 'completed' | 'failed';
  attempts: number;
  max_attempts: number;
  result_summary: string;
  error_message: string;
  duration_ms: number;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
}

export interface PasskeyRecord {
  id: number;
  credential_id: string;
  device_name: string;
  sign_count: number;
  created_at: string;
  last_used_at: string | null;
}

export interface ApiKeyRecord {
  id: number;
  name: string;
  key_prefix: string;
  scopes: string[];
  expires_at: string | null;
  last_used_at: string | null;
  created_at: string;
}

export interface UserPdfPasswordRecord {
  id: number;
  label: string;
  created_at: string;
  last_used_at: string | null;
  use_count: number;
  decryption_unavailable: boolean;
}

export interface UserPdfPasswordListResponse {
  passwords: UserPdfPasswordRecord[];
  maxCount: number;
  keyPersistent: boolean;
  keySource: 'pdf_env' | 'storage_env' | 'ephemeral';
}

export interface SecretVaultStatus {
  keyPersistent: boolean;
  keySource: 'secrets_env' | 'storage_env' | 'ephemeral';
  keyFingerprint?: string;
}

export interface SsoProviderRecord {
  id: number;
  name: string;
  provider_type: 'oidc' | 'saml';
  issuer_url: string;
  client_id: string;
  scopes: string;
  group_claim: string;
  auto_provision: number;
  default_group_id: number | null;
  enabled: number;
  has_client_secret?: boolean;
  client_secret_from_env?: boolean;
  client_secret_stored_in_db?: boolean;
  client_secret_decryption_unavailable?: boolean;
}

export interface OidcProviderTestReport {
  ok: true;
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksUri: string;
  userinfoEndpoint: string | null;
  endSessionEndpoint?: string | null;
  pkceS256Supported: boolean;
  advertisedAlgorithms: string[];
  compatibleAlgorithms: string[];
  postQuantumAlgorithms: string[];
  postQuantumReady: boolean;
  jwksKeyCount: number;
  jwksKeys: Array<{
    kid: string | null;
    kty: string;
    alg: string | null;
    use: string | null;
    postQuantum: boolean;
    supported: boolean;
  }>;
  supportedByArchivium: string[];
  latencyMs: number;
}

export interface MariaDbConfig {
  host: string;
  port: number;
  user: string;
  database: string;
  ssl: boolean;
}

export interface DatabasePublicStatus {
  activeDriver: 'sqlite' | 'mariadb';
  configuredDriver?: 'sqlite' | 'mariadb';
  lastStartupError?: string | null;
  sqliteFilename: string;
  sqlitePath: string;
  sqliteExists: boolean;
  sqliteSizeBytes: number;
  mariadb: MariaDbConfig;
  mariadbConfigured: boolean;
  mariadbPasswordSet: boolean;
  mariadbPasswordFromEnv: boolean;
  envLocks?: {
    DB_DRIVER: boolean;
    SQLITE_PATH: boolean;
    MARIADB_HOST: boolean;
    MARIADB_PORT: boolean;
    MARIADB_USER: boolean;
    MARIADB_DATABASE: boolean;
    MARIADB_SSL: boolean;
    MARIADB_PASSWORD: boolean;
  };
}

export interface SystemVariableEntry {
  key: string;
  label: string;
  description: string;
  category: 'app' | 'database' | 'ai_ocr' | 'secrets';
  inputType:
    | 'text'
    | 'url'
    | 'number'
    | 'boolean'
    | 'select'
    | 'runtime_secret'
    | 'encrypted_db_secret'
    | 'server_secret_only';
  options?: string[];
  value: string;
  isSet: boolean;
  source: 'env' | 'system' | 'default' | 'unset';
  lockedByEnv: boolean;
  readOnly: boolean;
  readOnlyReason: string | null;
  defaultValue: string;
  placeholder?: string;
}

export interface MariaDbTestResult {
  ok: true;
  version: string;
  latencyMs: number;
  databaseExists: boolean;
  existingTables: string[];
  userCount: number;
}

export interface DatabaseConversionReport {
  direction: 'sqlite_to_mariadb' | 'mariadb_to_sqlite';
  durationMs: number;
  totalRowsMigrated: number;
  switchedDriver: boolean;
  backupFile: string | null;
  status: DatabasePublicStatus;
  tables: Array<{
    table: string;
    sourceRows: number;
    migratedRows: number;
    targetRows: number;
  }>;
}

export interface AiConnectionTestResult {
  ok: true;
  provider: 'openai-compatible' | 'ollama';
  endpoint: string;
  latencyMs: number;
  models: string[];
}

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

export type StorageDriver = 'local' | 's3' | 'webdav';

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
  s3: {
    endpoint: string;
    region: string;
    bucket: string;
    prefix: string;
    accessKeyId: string;
    forcePathStyle: boolean;
  };
  s3SecretSet: boolean;
  s3SecretFromEnv: boolean;
  s3SecretStoredInDb?: boolean;
  s3SecretDecryptionUnavailable?: boolean;
  webdav: {
    baseUrl: string;
    username: string;
    prefix: string;
  };
  webdavPasswordSet: boolean;
  webdavPasswordFromEnv: boolean;
  webdavPasswordStoredInDb?: boolean;
  webdavPasswordDecryptionUnavailable?: boolean;
  secretVault?: SecretVaultStatus;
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

export interface AiProviderContextLimits {
  contextMaxTokens: number;
  maxOutputTokens: number;
  embeddingMaxTokens: number;
  truncateStrategy: 'head_tail' | 'head';
  maxInputChars: number;
  maxEmbeddingChars: number;
}

export interface LocalLoginPolicy {
  enabled: boolean;
  dbEnabled: boolean;
  lockedByEnv: boolean;
  source: 'env' | 'system' | 'default' | 'unset';
  emergencyEnvOverride: boolean;
}

export interface SystemSettingsPayload {
  restricted?: boolean;
  maxUploadMb?: number;
  db?: DatabasePublicStatus;
  storage?: StoragePublicStatus;
  secretVault?: SecretVaultStatus;
  localLogin?: LocalLoginPolicy;
  emailLedger?: EmailLedgerStats;
  trash?: TrashStats;
  envLocks?: Record<string, boolean>;
  ai: {
    enabled: boolean;
    provider: 'openai-compatible' | 'ollama' | 'unconfigured';
    fallbackEnabled?: boolean;
    fallbackProvider?: 'openai-compatible' | 'ollama' | null;
    llmProvider?: 'openai-compatible' | 'ollama' | 'unconfigured';
    llmFallbackProvider?: 'openai-compatible' | 'ollama' | null;
    llmModel: string;
    llmFallbackModel?: string;
    embeddingProvider?: 'openai-compatible' | 'ollama' | 'unconfigured';
    embeddingFallbackProvider?: 'openai-compatible' | 'ollama' | null;
    embeddingModel: string;
    embeddingFallbackModel?: string;
    preferLlmProvider?: 'auto' | 'openai-compatible' | 'ollama';
    preferEmbeddingProvider?: 'auto' | 'openai-compatible' | 'ollama';
    openaiBaseUrlConfigured: boolean;
    openaiApiKeyConfigured?: boolean;
    openaiApiKeySource?: 'env' | 'db' | 'unset';
    openaiApiKeyDecryptionUnavailable?: boolean;
    ollamaBaseUrlConfigured?: boolean;
    ollamaApiKeyConfigured?: boolean;
    ollamaApiKeySource?: 'env' | 'db' | 'unset';
    ollamaApiKeyDecryptionUnavailable?: boolean;
    autoCategorize: boolean;
    autoCalendarExtract: boolean;
    autoEmbed: boolean;
    ocrFallbackOnEmpty?: boolean;
    contextMaxTokens?: number;
    maxOutputTokens?: number;
    embeddingMaxTokens?: number;
    truncateStrategy?: 'head_tail' | 'head';
    openaiLimits?: AiProviderContextLimits;
    ollamaLimits?: AiProviderContextLimits;
  };
  settings?: {
    ai_enabled: boolean;
    ai_auto_categorize: boolean;
    ai_auto_calendar: boolean;
    ai_auto_embed: boolean;
    ai_ocr_fallback?: boolean;
    ai_prefer_provider: 'auto' | 'openai-compatible' | 'ollama';
    ai_prefer_llm_provider?: 'auto' | 'openai-compatible' | 'ollama';
    ai_prefer_embedding_provider?: 'auto' | 'openai-compatible' | 'ollama';
    ai_fallback_on_error?: boolean;
    ocr_language: string;
    openai_api_base_url?: string;
    openai_llm_model: string;
    openai_embedding_model: string;
    openai_context_max_tokens?: number;
    openai_max_output_tokens?: number;
    openai_embedding_max_tokens?: number;
    ollama_api_base_url?: string;
    ollama_llm_model?: string;
    ollama_embedding_model?: string;
    ollama_context_max_tokens?: number;
    ollama_max_output_tokens?: number;
    ollama_embedding_max_tokens?: number;
    ai_context_max_tokens?: number;
    ai_max_output_tokens?: number;
    ai_embedding_max_tokens?: number;
    ai_truncate_strategy?: 'head_tail' | 'head';
    app_url?: string;
    max_upload_mb?: number;
    auth_local_login_enabled?: boolean;
    email_ledger_retention_days?: number;
    trash_retention_days?: number;
  };
}

export interface LocalImportFileEntry {
  name: string;
  size: number;
  ext: string;
  modifiedAt: string;
  modeOctal: string;
  uid: number;
  gid: number;
  supported: boolean;
  oversized: boolean;
  readable: boolean;
  deletable: boolean;
  isSymlink: boolean;
  permissionIssues: string[];
}

export interface LocalImportInspection {
  configuredPath: string;
  resolvedPath: string;
  defaultPath: string;
  envLocked: boolean;
  exists: boolean;
  isDirectory: boolean;
  dirReadable: boolean;
  dirWritable: boolean;
  dirExecutable: boolean;
  writeDeleteProbeOk: boolean;
  dirModeOctal: string | null;
  dirUid: number | null;
  dirGid: number | null;
  processUid: number | null;
  processGid: number | null;
  permissionsOk: boolean;
  permissionErrors: string[];
  warnings: string[];
  files: LocalImportFileEntry[];
  importableCount: number;
  unsupportedCount: number;
  oversizedCount: number;
  subdirectoriesScanned: number;
  subdirectoriesIgnored: number;
  maxFileBytes: number;
}

export interface LocalImportRunResult {
  ok: boolean;
  importedCount: number;
  deletedCount: number;
  skippedCount: number;
  owner: {
    id: number;
    username: string;
    displayName: string;
  };
  imported: Array<{
    id: number;
    asn: string;
    title: string;
    originalFilename: string;
    deletedSource: boolean;
    pdfPasswordRequired: boolean;
  }>;
  errors: string[];
  inspection: LocalImportInspection;
}

export interface UserOwnershipSummary {
  userId: number;
  username: string;
  displayName: string;
  isActive: boolean;
  activeDocuments: number;
  trashedDocuments: number;
  calendarEvents: number;
  emailAccounts: number;
  calendarSyncSources: number;
  directShares: number;
  taxonomyLinks: number;
}

export interface OwnershipTransferReport {
  sourceUser: {
    id: number;
    username: string;
    displayName: string;
    deactivated: boolean;
  };
  targetUser: {
    id: number;
    username: string;
    displayName: string;
  };
  transferred: {
    activeDocuments: number;
    trashedDocuments: number;
    calendarEvents: number;
    emailAccounts: number;
    calendarSyncSources: number;
    directShares: number;
    taxonomyLinks: number;
  };
}

export const PERMISSION_LABELS: Record<string, string> = {
  'documents.read': 'Eigene & freigegebene Dokumente lesen',
  'documents.read_all': 'Alle Dokumente im Archiv sehen (z.B. Buchhaltung)',
  'documents.write': 'Dokumente hochladen & bearbeiten',
  'documents.delete': 'Eigene Dokumente löschen',
  'documents.share': 'Eigene Dokumente freigeben (Benutzer & Gruppen)',
  'documents.assign': 'Dokument-Eigentümer zuweisen & Freigaben verwalten',
  'documents.manage_all': 'Alle Dokumente & Kalender verwalten (Vollzugriff)',
  'calendar.read': 'Kalender einsehen',
  'calendar.write': 'Kalendertermine verwalten',
  'mail.configure': 'E-Mail-Abruf selbst einrichten & verwalten',
  'users.manage': 'Benutzer verwalten',
  'groups.manage': 'Gruppen verwalten',
  'ai.manage': 'KI-Pipeline steuern',
  'settings.manage': 'System & SSO konfigurieren',
};
