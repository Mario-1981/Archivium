import Database from 'better-sqlite3';
import mysql from 'mysql2/promise';
import fs from 'node:fs';
import path from 'node:path';
import { decryptSecret, encryptSecret, getSecretVaultStatus } from '../services/secretVault.ts';

export type DbDriver = 'sqlite' | 'mariadb';

export interface DbRunResult {
  changes: number;
  lastInsertRowid: number;
}

export interface DbAdapter {
  driver: DbDriver;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
  run(sql: string, params?: unknown[]): Promise<DbRunResult>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

const SQLITE_SCHEMA = `
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  email TEXT,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  permissions_json TEXT NOT NULL DEFAULT '[]',
  is_active INTEGER NOT NULL DEFAULT 1,
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  totp_secret TEXT,
  totp_recovery_hashes TEXT NOT NULL DEFAULT '[]',
  sso_provider_id INTEGER,
  sso_subject TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  pending_2fa INTEGER NOT NULL DEFAULT 0,
  sso_provider_id INTEGER REFERENCES sso_providers(id) ON DELETE SET NULL,
  sso_id_token_enc TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS passkeys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id TEXT NOT NULL UNIQUE,
  public_key TEXT NOT NULL,
  sign_count INTEGER NOT NULL DEFAULT 0,
  device_name TEXT NOT NULL,
  transports_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS auth_challenges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  challenge TEXT NOT NULL UNIQUE,
  user_id INTEGER,
  kind TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sso_providers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  provider_type TEXT NOT NULL DEFAULT 'oidc',
  issuer_url TEXT NOT NULL,
  client_id TEXT NOT NULL,
  client_secret_enc TEXT NOT NULL DEFAULT '',
  scopes TEXT NOT NULL DEFAULT 'openid profile email',
  group_claim TEXT NOT NULL DEFAULT 'groups',
  auto_provision INTEGER NOT NULL DEFAULT 1,
  default_group_id INTEGER REFERENCES user_groups(id) ON DELETE SET NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS user_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  permissions_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS user_group_members (
  group_id INTEGER NOT NULL REFERENCES user_groups(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, user_id)
);

CREATE TABLE IF NOT EXISTS correspondents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  match_pattern TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS document_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  color TEXT NOT NULL DEFAULT '#0f766e',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS user_taxonomy_items (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('correspondents', 'document_types', 'tags')),
  item_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, kind, item_id)
);
CREATE INDEX IF NOT EXISTS idx_user_taxonomy_items_kind_item ON user_taxonomy_items(kind, item_id);

CREATE TABLE IF NOT EXISTS calendar_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  color TEXT NOT NULL DEFAULT '#0f766e',
  description TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  archive_serial_number TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  stored_filename TEXT,
  archive_filename TEXT,
  archive_size INTEGER NOT NULL DEFAULT 0,
  mime_type TEXT NOT NULL DEFAULT 'text/plain',
  file_size INTEGER NOT NULL DEFAULT 0,
  checksum TEXT NOT NULL DEFAULT '',
  owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  correspondent_id INTEGER REFERENCES correspondents(id) ON DELETE SET NULL,
  document_type_id INTEGER REFERENCES document_types(id) ON DELETE SET NULL,
  document_date TEXT,
  ocr_raw_text TEXT NOT NULL DEFAULT '',
  ocr_verified_text TEXT NOT NULL DEFAULT '',
  ocr_status TEXT NOT NULL DEFAULT 'pending',
  ocr_verification_notes TEXT NOT NULL DEFAULT '',
  ocr_confidence INTEGER NOT NULL DEFAULT 0,
  ai_summary TEXT NOT NULL DEFAULT '',
  ai_categorized INTEGER NOT NULL DEFAULT 0,
  embedding_json TEXT,
  deleted_at TEXT,
  deleted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS document_tags (
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (document_id, tag_id)
);

CREATE TABLE IF NOT EXISTS document_permissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  principal_type TEXT NOT NULL CHECK(principal_type IN ('user', 'group')),
  principal_id INTEGER NOT NULL,
  access_level TEXT NOT NULL DEFAULT 'read' CHECK(access_level IN ('read', 'write', 'admin')),
  can_read INTEGER NOT NULL DEFAULT 1,
  can_write INTEGER NOT NULL DEFAULT 0,
  can_delete INTEGER NOT NULL DEFAULT 0,
  UNIQUE(document_id, principal_type, principal_id)
);

CREATE TABLE IF NOT EXISTS document_reads (
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (document_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_document_reads_user ON document_reads(user_id);

CREATE TABLE IF NOT EXISTS calendar_sync_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  source_type TEXT NOT NULL DEFAULT 'ics_url',
  url TEXT NOT NULL,
  sync_direction TEXT NOT NULL DEFAULT 'pull',
  auth_username TEXT NOT NULL DEFAULT '',
  auth_password_enc TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#4f46e5',
  auto_sync_minutes INTEGER NOT NULL DEFAULT 60,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_synced_at TEXT,
  last_sync_status TEXT NOT NULL DEFAULT 'idle',
  last_sync_message TEXT NOT NULL DEFAULT '',
  last_event_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS calendar_feed_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  include_external INTEGER NOT NULL DEFAULT 0,
  include_pending INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_accessed_at TEXT
);

CREATE TABLE IF NOT EXISTS calendar_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
  owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  event_date TEXT NOT NULL,
  event_time TEXT,
  category TEXT NOT NULL DEFAULT 'Frist',
  ai_extracted INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'confirmed',
  reminder_days INTEGER NOT NULL DEFAULT 3,
  external_uid TEXT,
  sync_source_id INTEGER REFERENCES calendar_sync_sources(id) ON DELETE CASCADE,
  external_source_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS async_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER REFERENCES documents(id) ON DELETE CASCADE,
  job_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  payload_json TEXT NOT NULL DEFAULT '{}',
  result_summary TEXT NOT NULL DEFAULT '',
  error_message TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  started_at TEXT,
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS email_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  email_address TEXT NOT NULL DEFAULT '',
  imap_host TEXT NOT NULL,
  imap_port INTEGER NOT NULL DEFAULT 993,
  imap_security TEXT NOT NULL DEFAULT 'tls',
  imap_username TEXT NOT NULL,
  imap_password_enc TEXT NOT NULL DEFAULT '',
  folder TEXT NOT NULL DEFAULT 'INBOX',
  only_unread INTEGER NOT NULL DEFAULT 1,
  sender_filter TEXT NOT NULL DEFAULT '',
  subject_filter TEXT NOT NULL DEFAULT '',
  attachment_only INTEGER NOT NULL DEFAULT 1,
  save_matching_email_as_pdf INTEGER NOT NULL DEFAULT 0,
  email_pdf_senders TEXT NOT NULL DEFAULT '',
  email_pdf_keywords TEXT NOT NULL DEFAULT 'Rechnung, Invoice, Beleg, Quittung, Gutschrift, Zahlungsbeleg, Bestellbestätigung, Abrechnung, Mahnung, Zahlungserinnerung',
  post_action TEXT NOT NULL DEFAULT 'mark_read',
  move_to_folder TEXT NOT NULL DEFAULT '',
  imap_tag TEXT NOT NULL DEFAULT '',
  skip_imap_tags TEXT NOT NULL DEFAULT '',
  auto_poll_minutes INTEGER NOT NULL DEFAULT 15,
  run_ai_pipeline INTEGER NOT NULL DEFAULT 1,
  default_tag_id INTEGER REFERENCES tags(id) ON DELETE SET NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  managed_by_admin INTEGER NOT NULL DEFAULT 0,
  locked_fields_json TEXT NOT NULL DEFAULT '[]',
  created_by_admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  last_polled_at TEXT,
  last_poll_status TEXT NOT NULL DEFAULT 'idle',
  last_poll_message TEXT NOT NULL DEFAULT '',
  total_imported_docs INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS email_import_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_uid TEXT NOT NULL,
  message_subject TEXT NOT NULL DEFAULT '',
  message_from TEXT NOT NULL DEFAULT '',
  message_date TEXT,
  attachments_imported INTEGER NOT NULL DEFAULT 0,
  document_ids_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'imported',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(account_id, message_uid)
);

CREATE TABLE IF NOT EXISTS email_processed_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_fingerprint TEXT NOT NULL,
  message_id_header TEXT NOT NULL DEFAULT '',
  last_uid_key TEXT NOT NULL DEFAULT '',
  legacy_uid_key TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'processed',
  first_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(account_id, message_fingerprint)
);
CREATE INDEX IF NOT EXISTS idx_epm_account_uid ON email_processed_messages(account_id, last_uid_key);
CREATE INDEX IF NOT EXISTS idx_epm_account_legacy_uid ON email_processed_messages(account_id, legacy_uid_key);

CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL DEFAULT '[]',
  expires_at TEXT,
  last_used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS user_pdf_passwords (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT '',
  password_enc TEXT NOT NULL,
  password_fingerprint TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT,
  use_count INTEGER NOT NULL DEFAULT 0,
  UNIQUE(user_id, password_fingerprint)
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_documents_owner ON documents(owner_id);
CREATE INDEX IF NOT EXISTS idx_documents_type ON documents(document_type_id);
CREATE INDEX IF NOT EXISTS idx_documents_correspondent ON documents(correspondent_id);
CREATE INDEX IF NOT EXISTS idx_calendar_date ON calendar_events(event_date);
CREATE INDEX IF NOT EXISTS idx_calendar_sync_source ON calendar_events(sync_source_id);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON async_jobs(status, created_at);
CREATE INDEX IF NOT EXISTS idx_email_accounts_owner ON email_accounts(owner_id);
CREATE INDEX IF NOT EXISTS idx_email_import_logs_account ON email_import_logs(account_id, created_at);
CREATE INDEX IF NOT EXISTS idx_api_keys_user ON api_keys(user_id);
CREATE INDEX IF NOT EXISTS idx_user_pdf_passwords_user ON user_pdf_passwords(user_id);
`;

export function getMariaDbSchemaSql(): string {
  return `-- Archivium MariaDB 10.11+ / 11.x Schema
-- Kompatibel mit dem Node.js/TypeScript-Adapter (DB_DRIVER=mariadb) und dem Rust/SQLx-Backend.

CREATE DATABASE IF NOT EXISTS archivium CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE archivium;

CREATE TABLE IF NOT EXISTS users (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(128) NOT NULL UNIQUE,
  email VARCHAR(255) NULL,
  display_name VARCHAR(255) NOT NULL,
  password_hash TEXT NOT NULL,
  permissions_json LONGTEXT NOT NULL DEFAULT '[]',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  totp_enabled TINYINT(1) NOT NULL DEFAULT 0,
  totp_secret VARCHAR(255) NULL,
  totp_recovery_hashes LONGTEXT NOT NULL DEFAULT '[]',
  sso_provider_id BIGINT NULL,
  sso_subject VARCHAR(255) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_login_at DATETIME NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sessions (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NOT NULL,
  token_hash VARCHAR(128) NOT NULL UNIQUE,
  pending_2fa TINYINT(1) NOT NULL DEFAULT 0,
  sso_provider_id BIGINT NULL,
  sso_id_token_enc LONGTEXT NULL,
  expires_at DATETIME NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS passkeys (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NOT NULL,
  credential_id VARCHAR(512) NOT NULL UNIQUE,
  public_key TEXT NOT NULL,
  sign_count BIGINT NOT NULL DEFAULT 0,
  device_name VARCHAR(255) NOT NULL,
  transports_json TEXT NOT NULL DEFAULT '[]',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_used_at DATETIME NULL,
  CONSTRAINT fk_passkeys_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS auth_challenges (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  challenge VARCHAR(255) NOT NULL UNIQUE,
  user_id BIGINT NULL,
  kind VARCHAR(64) NOT NULL,
  expires_at DATETIME NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sso_providers (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  provider_type VARCHAR(32) NOT NULL DEFAULT 'oidc',
  issuer_url VARCHAR(512) NOT NULL,
  client_id VARCHAR(255) NOT NULL,
  client_secret_enc TEXT NOT NULL DEFAULT '',
  scopes VARCHAR(255) NOT NULL DEFAULT 'openid profile email',
  group_claim VARCHAR(128) NOT NULL DEFAULT 'groups',
  auto_provision TINYINT(1) NOT NULL DEFAULT 1,
  default_group_id BIGINT NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_groups (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(255) NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  permissions_json LONGTEXT NOT NULL DEFAULT '[]',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_group_members (
  group_id BIGINT NOT NULL,
  user_id BIGINT NOT NULL,
  PRIMARY KEY (group_id, user_id),
  CONSTRAINT fk_ugm_group FOREIGN KEY (group_id) REFERENCES user_groups(id) ON DELETE CASCADE,
  CONSTRAINT fk_ugm_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS correspondents (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(255) NOT NULL UNIQUE,
  match_pattern VARCHAR(255) NOT NULL DEFAULT '',
  description VARCHAR(300) NOT NULL DEFAULT '',
  created_by BIGINT NULL,
  CONSTRAINT fk_correspondents_created_by FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS document_types (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(255) NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  created_by BIGINT NULL,
  CONSTRAINT fk_document_types_created_by FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tags (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(128) NOT NULL UNIQUE,
  color VARCHAR(32) NOT NULL DEFAULT '#0f766e',
  created_by BIGINT NULL,
  CONSTRAINT fk_tags_created_by FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_taxonomy_items (
  user_id BIGINT NOT NULL,
  kind VARCHAR(32) NOT NULL,
  item_id BIGINT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, kind, item_id),
  CONSTRAINT fk_uti_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_uti_kind_item (kind, item_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS calendar_categories (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(128) NOT NULL UNIQUE,
  color VARCHAR(32) NOT NULL DEFAULT '#0f766e',
  description VARCHAR(300) NOT NULL DEFAULT ''
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS documents (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  archive_serial_number VARCHAR(64) NOT NULL UNIQUE,
  title VARCHAR(512) NOT NULL,
  original_filename VARCHAR(512) NOT NULL,
  stored_filename VARCHAR(512) NULL,
  archive_filename VARCHAR(512) NULL,
  archive_size BIGINT NOT NULL DEFAULT 0,
  mime_type VARCHAR(128) NOT NULL DEFAULT 'text/plain',
  file_size BIGINT NOT NULL DEFAULT 0,
  checksum VARCHAR(128) NOT NULL DEFAULT '',
  owner_id BIGINT NULL,
  correspondent_id BIGINT NULL,
  document_type_id BIGINT NULL,
  document_date VARCHAR(32) NULL,
  ocr_raw_text LONGTEXT NOT NULL DEFAULT '',
  ocr_verified_text LONGTEXT NOT NULL DEFAULT '',
  ocr_status VARCHAR(32) NOT NULL DEFAULT 'pending',
  ocr_verification_notes TEXT NOT NULL DEFAULT '',
  ocr_confidence INT NOT NULL DEFAULT 0,
  ai_summary TEXT NOT NULL DEFAULT '',
  ai_categorized TINYINT(1) NOT NULL DEFAULT 0,
  embedding_json LONGTEXT NULL,
  deleted_at DATETIME NULL,
  deleted_by BIGINT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_doc_owner FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_doc_correspondent FOREIGN KEY (correspondent_id) REFERENCES correspondents(id) ON DELETE SET NULL,
  CONSTRAINT fk_doc_type FOREIGN KEY (document_type_id) REFERENCES document_types(id) ON DELETE SET NULL,
  INDEX idx_doc_deleted_at (deleted_at),
  FULLTEXT KEY ft_doc_content (title, ocr_raw_text, ocr_verified_text, ai_summary)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS document_tags (
  document_id BIGINT NOT NULL,
  tag_id BIGINT NOT NULL,
  PRIMARY KEY (document_id, tag_id),
  CONSTRAINT fk_dt_doc FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE,
  CONSTRAINT fk_dt_tag FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS document_permissions (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  document_id BIGINT NOT NULL,
  principal_type ENUM('user', 'group') NOT NULL,
  principal_id BIGINT NOT NULL,
  access_level ENUM('read', 'write', 'admin') NOT NULL DEFAULT 'read',
  can_read TINYINT(1) NOT NULL DEFAULT 1,
  can_write TINYINT(1) NOT NULL DEFAULT 0,
  can_delete TINYINT(1) NOT NULL DEFAULT 0,
  UNIQUE KEY uq_doc_principal (document_id, principal_type, principal_id),
  CONSTRAINT fk_dp_doc FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS document_reads (
  document_id BIGINT NOT NULL,
  user_id BIGINT NOT NULL,
  read_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (document_id, user_id),
  INDEX idx_document_reads_user (user_id),
  CONSTRAINT fk_dr_doc FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE,
  CONSTRAINT fk_dr_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS calendar_sync_sources (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  owner_id BIGINT NOT NULL,
  name VARCHAR(255) NOT NULL,
  source_type VARCHAR(32) NOT NULL DEFAULT 'ics_url',
  url VARCHAR(1024) NOT NULL,
  sync_direction VARCHAR(32) NOT NULL DEFAULT 'pull',
  auth_username VARCHAR(255) NOT NULL DEFAULT '',
  auth_password_enc TEXT NOT NULL DEFAULT '',
  color VARCHAR(32) NOT NULL DEFAULT '#4f46e5',
  auto_sync_minutes INT NOT NULL DEFAULT 60,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  last_synced_at VARCHAR(64) NULL,
  last_sync_status VARCHAR(32) NOT NULL DEFAULT 'idle',
  last_sync_message TEXT NOT NULL DEFAULT '',
  last_event_count INT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_css_owner FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS calendar_feed_tokens (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NOT NULL UNIQUE,
  token_hash VARCHAR(128) NOT NULL UNIQUE,
  include_external TINYINT(1) NOT NULL DEFAULT 0,
  include_pending TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_accessed_at VARCHAR(64) NULL,
  CONSTRAINT fk_cft_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS calendar_events (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  document_id BIGINT NULL,
  owner_id BIGINT NULL,
  title VARCHAR(255) NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  event_date VARCHAR(32) NOT NULL,
  event_time VARCHAR(16) NULL,
  category VARCHAR(64) NOT NULL DEFAULT 'Frist',
  ai_extracted TINYINT(1) NOT NULL DEFAULT 0,
  status VARCHAR(32) NOT NULL DEFAULT 'confirmed',
  reminder_days INT NOT NULL DEFAULT 3,
  external_uid VARCHAR(255) NULL,
  sync_source_id BIGINT NULL,
  external_source_name VARCHAR(255) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_ce_doc FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE SET NULL,
  CONSTRAINT fk_ce_owner FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_ce_sync FOREIGN KEY (sync_source_id) REFERENCES calendar_sync_sources(id) ON DELETE CASCADE,
  INDEX idx_ce_date (event_date),
  INDEX idx_ce_sync (sync_source_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS async_jobs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  document_id BIGINT NULL,
  job_type VARCHAR(64) NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'queued',
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 3,
  payload_json LONGTEXT NOT NULL DEFAULT '{}',
  result_summary TEXT NOT NULL DEFAULT '',
  error_message TEXT NOT NULL DEFAULT '',
  duration_ms INT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  started_at DATETIME NULL,
  completed_at DATETIME NULL,
  CONSTRAINT fk_jobs_doc FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE,
  INDEX idx_jobs_status (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS email_accounts (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  owner_id BIGINT NOT NULL,
  name VARCHAR(255) NOT NULL,
  email_address VARCHAR(255) NOT NULL DEFAULT '',
  imap_host VARCHAR(255) NOT NULL,
  imap_port INT NOT NULL DEFAULT 993,
  imap_security VARCHAR(16) NOT NULL DEFAULT 'tls',
  imap_username VARCHAR(255) NOT NULL,
  imap_password_enc TEXT NOT NULL DEFAULT '',
  folder TEXT NOT NULL DEFAULT 'INBOX',
  only_unread TINYINT(1) NOT NULL DEFAULT 1,
  sender_filter TEXT NOT NULL DEFAULT '',
  subject_filter TEXT NOT NULL DEFAULT '',
  attachment_only TINYINT(1) NOT NULL DEFAULT 1,
  save_matching_email_as_pdf TINYINT(1) NOT NULL DEFAULT 0,
  email_pdf_senders TEXT NOT NULL DEFAULT '',
  email_pdf_keywords TEXT NOT NULL DEFAULT '',
  post_action VARCHAR(32) NOT NULL DEFAULT 'mark_read',
  move_to_folder VARCHAR(255) NOT NULL DEFAULT '',
  imap_tag VARCHAR(128) NOT NULL DEFAULT '',
  skip_imap_tags VARCHAR(512) NOT NULL DEFAULT '',
  auto_poll_minutes INT NOT NULL DEFAULT 15,
  run_ai_pipeline TINYINT(1) NOT NULL DEFAULT 1,
  default_tag_id BIGINT NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  managed_by_admin TINYINT(1) NOT NULL DEFAULT 0,
  locked_fields_json TEXT NOT NULL DEFAULT '[]',
  created_by_admin_id BIGINT NULL,
  last_polled_at VARCHAR(64) NULL,
  last_poll_status VARCHAR(32) NOT NULL DEFAULT 'idle',
  last_poll_message TEXT NOT NULL DEFAULT '',
  total_imported_docs INT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_ea_owner FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_ea_tag FOREIGN KEY (default_tag_id) REFERENCES tags(id) ON DELETE SET NULL,
  CONSTRAINT fk_ea_admin FOREIGN KEY (created_by_admin_id) REFERENCES users(id) ON DELETE SET NULL,
  INDEX idx_ea_owner (owner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS email_import_logs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  account_id BIGINT NOT NULL,
  owner_id BIGINT NOT NULL,
  message_uid VARCHAR(255) NOT NULL,
  message_subject VARCHAR(255) NOT NULL DEFAULT '',
  message_from VARCHAR(255) NOT NULL DEFAULT '',
  message_date VARCHAR(32) NULL,
  attachments_imported INT NOT NULL DEFAULT 0,
  document_ids_json TEXT NOT NULL DEFAULT '[]',
  status VARCHAR(32) NOT NULL DEFAULT 'imported',
  notes TEXT NOT NULL DEFAULT '',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_eil_acc_uid (account_id, message_uid),
  CONSTRAINT fk_eil_account FOREIGN KEY (account_id) REFERENCES email_accounts(id) ON DELETE CASCADE,
  CONSTRAINT fk_eil_owner FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_eil_account (account_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS email_processed_messages (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  account_id BIGINT NOT NULL,
  owner_id BIGINT NOT NULL,
  message_fingerprint VARCHAR(128) NOT NULL,
  message_id_header VARCHAR(512) NOT NULL DEFAULT '',
  last_uid_key VARCHAR(255) NOT NULL DEFAULT '',
  legacy_uid_key VARCHAR(255) NOT NULL DEFAULT '',
  status VARCHAR(32) NOT NULL DEFAULT 'processed',
  first_seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_epm_acc_fp (account_id, message_fingerprint),
  CONSTRAINT fk_epm_account FOREIGN KEY (account_id) REFERENCES email_accounts(id) ON DELETE CASCADE,
  CONSTRAINT fk_epm_owner FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_epm_account_uid (account_id, last_uid_key),
  INDEX idx_epm_account_legacy_uid (account_id, legacy_uid_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS api_keys (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NOT NULL,
  name VARCHAR(120) NOT NULL,
  key_prefix VARCHAR(32) NOT NULL,
  key_hash VARCHAR(128) NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL DEFAULT '[]',
  expires_at VARCHAR(64) NULL,
  last_used_at VARCHAR(64) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_ak_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_ak_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_pdf_passwords (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NOT NULL,
  label VARCHAR(120) NOT NULL DEFAULT '',
  password_enc TEXT NOT NULL,
  password_fingerprint VARCHAR(128) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_used_at VARCHAR(64) NULL,
  use_count INT NOT NULL DEFAULT 0,
  UNIQUE KEY uq_upp_user_fp (user_id, password_fingerprint),
  CONSTRAINT fk_upp_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_upp_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS app_settings (
  \`key\` VARCHAR(128) PRIMARY KEY,
  value LONGTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
`;
}

class SqliteAdapter implements DbAdapter {
  driver: DbDriver = 'sqlite';
  private db: Database.Database;

  constructor(dbPath: string) {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    this.db = new Database(dbPath);
    this.db.pragma('foreign_keys = ON');
    this.db.pragma('journal_mode = WAL');
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const stmt = this.db.prepare(sql);
    return stmt.all(...params) as T[];
  }

  async get<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    const stmt = this.db.prepare(sql);
    return stmt.get(...params) as T | undefined;
  }

  async run(sql: string, params: unknown[] = []): Promise<DbRunResult> {
    const stmt = this.db.prepare(sql);
    const info = stmt.run(...params);
    return {
      changes: info.changes,
      lastInsertRowid: Number(info.lastInsertRowid),
    };
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async close(): Promise<void> {
    this.db.close();
  }
}

export interface MariaDbConfig {
  host: string;
  port: number;
  user: string;
  database: string;
  ssl: boolean;
}

export interface PersistedDbConfig {
  activeDriver: DbDriver;
  sqliteFilename: string;
  mariadb: MariaDbConfig;
  mariadbPasswordEnc?: string;
}

export interface DatabasePublicStatus {
  activeDriver: DbDriver;
  configuredDriver: DbDriver;
  lastStartupError: string | null;
  sqliteFilename: string;
  sqlitePath: string;
  sqliteExists: boolean;
  sqliteSizeBytes: number;
  mariadb: MariaDbConfig;
  mariadbConfigured: boolean;
  mariadbPasswordSet: boolean;
  mariadbPasswordFromEnv: boolean;
  envLocks: {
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

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_CONFIG_FILE = path.join(DATA_DIR, 'db-config.json');
const MARIADB_PASSWORD_SECRET_SCOPE = 'db:mariadb_password';

let runtimeMariaDbPassword: string | null = null;
let lastMariaDbStartupError: string | null = null;

export function isEnvVarSet(name: string): boolean {
  const val = process.env[name];
  return typeof val === 'string' && val.trim().length > 0;
}

export function getDbEnvLocks(): DatabasePublicStatus['envLocks'] {
  return {
    DB_DRIVER: isEnvVarSet('DB_DRIVER'),
    SQLITE_PATH: isEnvVarSet('SQLITE_PATH'),
    MARIADB_HOST: isEnvVarSet('MARIADB_HOST'),
    MARIADB_PORT: isEnvVarSet('MARIADB_PORT'),
    MARIADB_USER: isEnvVarSet('MARIADB_USER'),
    MARIADB_DATABASE: isEnvVarSet('MARIADB_DATABASE'),
    MARIADB_SSL: isEnvVarSet('MARIADB_SSL'),
    MARIADB_PASSWORD: isEnvVarSet('MARIADB_PASSWORD'),
  };
}

export function getSqliteSchemaSql(): string {
  return SQLITE_SCHEMA;
}

export function resolveSafeSqlitePath(filename?: string): { filename: string; fullPath: string } {
  const envDefault = path.basename(process.env.SQLITE_PATH || 'archivium.db');
  const rawName = (filename || envDefault).trim() || 'archivium.db';
  const base = path.basename(rawName).replace(/[^a-zA-Z0-9._-]/g, '_');
  const safeName = base.endsWith('.db') || base.endsWith('.sqlite') ? base : `${base}.db`;
  const fullPath = path.resolve(DATA_DIR, safeName);
  if (!fullPath.startsWith(DATA_DIR + path.sep)) {
    throw new Error('Ungültiger SQLite-Dateipfad.');
  }
  return { filename: safeName, fullPath };
}

export function validateMariaDbConfig(cfg: Partial<MariaDbConfig>): MariaDbConfig {
  const host = (cfg.host || '').trim();
  if (!host || /\s/.test(host) || host.length > 255) {
    throw new Error('Bitte einen gültigen MariaDB-Hostnamen oder eine IP-Adresse angeben.');
  }
  const port = Number(cfg.port || 3306);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('MariaDB-Port muss zwischen 1 und 65535 liegen.');
  }
  const user = (cfg.user || '').trim();
  if (!user || user.length > 128) {
    throw new Error('Bitte einen MariaDB-Benutzernamen angeben.');
  }
  const database = (cfg.database || 'archivium').trim();
  if (!/^[a-zA-Z0-9_]{1,64}$/.test(database)) {
    throw new Error('Datenbankname darf nur Buchstaben, Ziffern und Unterstriche enthalten (max. 64 Zeichen).');
  }
  return {
    host,
    port,
    user,
    database,
    ssl: Boolean(cfg.ssl),
  };
}

export function loadPersistedDbConfig(): PersistedDbConfig {
  const locks = getDbEnvLocks();
  const envDriver: DbDriver =
    (process.env.DB_DRIVER || 'sqlite').trim().toLowerCase() === 'mariadb' ? 'mariadb' : 'sqlite';
  const envSqliteFilename = path.basename((process.env.SQLITE_PATH || 'archivium.db').trim());
  const envMariaHost = (process.env.MARIADB_HOST || '').trim();
  const envMariaPort = Number((process.env.MARIADB_PORT || '3306').trim()) || 3306;
  const envMariaUser = (process.env.MARIADB_USER || '').trim();
  const envMariaDatabase = (process.env.MARIADB_DATABASE || 'archivium').trim();
  const envMariaSsl = (process.env.MARIADB_SSL || '').trim().toLowerCase() === 'true';

  let fileCfg: Partial<PersistedDbConfig> = {};
  try {
    if (fs.existsSync(DB_CONFIG_FILE)) {
      fileCfg = JSON.parse(fs.readFileSync(DB_CONFIG_FILE, 'utf-8')) as Partial<PersistedDbConfig>;
    }
  } catch (err) {
    console.warn('Could not read db-config.json, using defaults:', err);
  }

  // Strict ENV precedence: whenever an ENV var is set, it always overrides db-config.json
  return {
    activeDriver: locks.DB_DRIVER
      ? envDriver
      : fileCfg.activeDriver === 'mariadb'
        ? 'mariadb'
        : 'sqlite',
    sqliteFilename: locks.SQLITE_PATH
      ? envSqliteFilename
      : fileCfg.sqliteFilename || envSqliteFilename,
    mariadb: {
      host: locks.MARIADB_HOST ? envMariaHost : fileCfg.mariadb?.host ?? envMariaHost,
      port: locks.MARIADB_PORT
        ? envMariaPort
        : Number(fileCfg.mariadb?.port || envMariaPort || 3306),
      user: locks.MARIADB_USER ? envMariaUser : fileCfg.mariadb?.user ?? envMariaUser,
      database: locks.MARIADB_DATABASE
        ? envMariaDatabase
        : fileCfg.mariadb?.database || envMariaDatabase,
      ssl: locks.MARIADB_SSL ? envMariaSsl : Boolean(fileCfg.mariadb?.ssl ?? envMariaSsl),
    },
    ...(typeof fileCfg.mariadbPasswordEnc === 'string' && fileCfg.mariadbPasswordEnc.trim()
      ? { mariadbPasswordEnc: fileCfg.mariadbPasswordEnc.trim() }
      : {}),
  };
}

export function savePersistedDbConfig(cfg: PersistedDbConfig): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  let existingEnc: string | undefined = cfg.mariadbPasswordEnc;
  if (!existingEnc) {
    try {
      if (fs.existsSync(DB_CONFIG_FILE)) {
        const prev = JSON.parse(fs.readFileSync(DB_CONFIG_FILE, 'utf-8')) as Partial<PersistedDbConfig>;
        if (typeof prev.mariadbPasswordEnc === 'string' && prev.mariadbPasswordEnc.trim()) {
          existingEnc = prev.mariadbPasswordEnc.trim();
        }
      }
    } catch {
      // ignore
    }
  }
  if (!isEnvVarSet('MARIADB_PASSWORD') && runtimeMariaDbPassword && getSecretVaultStatus().keyPersistent) {
    try {
      existingEnc = encryptSecret(MARIADB_PASSWORD_SECRET_SCOPE, runtimeMariaDbPassword);
    } catch {
      // keep existing or RAM-only if encryption fails
    }
  }
  // Never store plaintext passwords on disk
  const sanitized: PersistedDbConfig = {
    activeDriver: cfg.activeDriver,
    sqliteFilename: resolveSafeSqlitePath(cfg.sqliteFilename).filename,
    mariadb: {
      host: cfg.mariadb.host,
      port: cfg.mariadb.port,
      user: cfg.mariadb.user,
      database: cfg.mariadb.database,
      ssl: Boolean(cfg.mariadb.ssl),
    },
    ...(existingEnc ? { mariadbPasswordEnc: existingEnc } : {}),
  };
  fs.writeFileSync(DB_CONFIG_FILE, JSON.stringify(sanitized, null, 2), 'utf-8');
}

export function setRuntimeMariaDbPassword(password?: string | null): void {
  if (isEnvVarSet('MARIADB_PASSWORD')) {
    return;
  }
  if (typeof password === 'string' && password.length > 0) {
    runtimeMariaDbPassword = password;
  }
}

export function clearRuntimeMariaDbPassword(): void {
  runtimeMariaDbPassword = null;
}

export function resolveMariaDbPassword(overridePassword?: string | null): string {
  // ENV always takes strict priority when configured
  if (isEnvVarSet('MARIADB_PASSWORD')) {
    return process.env.MARIADB_PASSWORD!;
  }
  if (typeof overridePassword === 'string' && overridePassword.length > 0) {
    return overridePassword;
  }
  if (runtimeMariaDbPassword !== null) {
    return runtimeMariaDbPassword;
  }
  try {
    const persisted = loadPersistedDbConfig();
    if (persisted.mariadbPasswordEnc) {
      const decrypted = decryptSecret(MARIADB_PASSWORD_SECRET_SCOPE, persisted.mariadbPasswordEnc);
      if (decrypted) {
        runtimeMariaDbPassword = decrypted;
        return decrypted;
      }
    }
  } catch {
    // ignore decrypt error and fall back to empty
  }
  return '';
}

const ISO_DATETIME_PARAM_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

function toMariaDbUtcDatetime(d: Date): string {
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

export class MariaDbAdapter implements DbAdapter {
  driver: DbDriver = 'mariadb';
  private pool: mysql.Pool;
  readonly config: MariaDbConfig;

  constructor(config: MariaDbConfig, password: string) {
    this.config = config;
    this.pool = mysql.createPool({
      host: config.host,
      port: config.port,
      user: config.user,
      password,
      database: config.database,
      waitForConnections: true,
      connectionLimit: 10,
      connectTimeout: 6000,
      multipleStatements: true,
      charset: 'utf8mb4',
      timezone: 'Z',
      ssl: config.ssl ? { rejectUnauthorized: false } : undefined,
    });
    // Ensure MariaDB session time_zone is UTC so DEFAULT CURRENT_TIMESTAMP and
    // ON UPDATE CURRENT_TIMESTAMP write UTC values matching mysql2 timezone:'Z'
    // (otherwise a MariaDB server in CET/CEST writes local time which is then
    // interpreted as UTC and shifted +1h/+2h in the browser).
    this.pool.on('connection', (conn) => {
      const rawConn = conn as unknown as {
        query: (sql: string, cb: (err: Error | null) => void) => void;
      };
      rawConn.query("SET time_zone = '+00:00'", (err) => {
        if (err) {
          console.warn('[mariadb] Could not set session time_zone to UTC (+00:00):', err.message);
        }
      });
    });
  }

  private normalizeSql(sql: string): string {
    return sql
      .replace(/\bINSERT\s+OR\s+IGNORE\s+INTO\b/gi, 'INSERT IGNORE INTO')
      .replace(/datetime\('now',\s*'-2 hours'\)/gi, 'DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 HOUR)')
      .replace(/datetime\('now'\)/gi, 'UTC_TIMESTAMP()')
      .replace(/\bCURRENT_TIMESTAMP\b/gi, 'UTC_TIMESTAMP()')
      .replace(/(?<!`)\bkey\b(?!`)/g, '`key`');
  }

  private normalizeParams(
    params: unknown[]
  ): Array<string | number | boolean | null | Buffer> {
    return params.map((p) => {
      if (p === undefined) return null;
      if (p instanceof Date) {
        return Number.isNaN(p.getTime()) ? null : toMariaDbUtcDatetime(p);
      }
      if (typeof p === 'string' && ISO_DATETIME_PARAM_RE.test(p)) {
        const parsed = new Date(p);
        if (!Number.isNaN(parsed.getTime())) {
          return toMariaDbUtcDatetime(parsed);
        }
      }
      return p as string | number | boolean | null | Buffer;
    });
  }

  private normalizeRows<T>(rows: unknown[]): T[] {
    if (!Array.isArray(rows)) return [];
    return rows.map((row) => {
      if (!row || typeof row !== 'object') return row as T;
      const record = row as Record<string, unknown>;
      let out: Record<string, unknown> | null = null;
      for (const [k, v] of Object.entries(record)) {
        if (v instanceof Date) {
          if (!out) out = { ...record };
          out[k] = Number.isNaN(v.getTime()) ? null : v.toISOString();
        }
      }
      return (out ?? record) as T;
    });
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const [rows] = await this.pool.execute(
      this.normalizeSql(sql),
      this.normalizeParams(params)
    );
    return this.normalizeRows<T>(rows as unknown[]);
  }

  async get<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    const rows = await this.query<T>(sql, params);
    return rows[0];
  }

  async run(sql: string, params: unknown[] = []): Promise<DbRunResult> {
    const [result] = await this.pool.execute<mysql.ResultSetHeader>(
      this.normalizeSql(sql),
      this.normalizeParams(params)
    );
    return {
      changes: result.affectedRows ?? 0,
      lastInsertRowid: Number(result.insertId ?? 0),
    };
  }

  async exec(sql: string): Promise<void> {
    await this.pool.query(sql);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

async function execMariaDbDdlSafe(adapter: MariaDbAdapter, stmt: string): Promise<void> {
  const tryExec = async (sql: string) => {
    try {
      await adapter.exec(sql);
    } catch (err: unknown) {
      const mysqlErr = err as { errno?: number; code?: string };
      // MySQL 8.0 compatibility fallback when TEXT/LONGTEXT literal DEFAULT is disallowed (errno 1101)
      if (mysqlErr?.errno === 1101 || mysqlErr?.code === 'ER_BLOB_CANT_HAVE_DEFAULT') {
        const compatStmt = sql.replace(
          /\b(LONGTEXT|TEXT)\s+NOT\s+NULL\s+DEFAULT\s+'([^']*)'/gi,
          '$1 NULL'
        );
        await adapter.exec(compatStmt);
        return;
      }
      // Existing databases may have legacy INT/UNSIGNED/MyISAM PKs causing FK errno 1005/150/3780
      if (
        /CREATE\s+TABLE/i.test(sql) &&
        /FOREIGN\s+KEY/i.test(sql) &&
        (mysqlErr?.errno === 1005 ||
          mysqlErr?.errno === 150 ||
          mysqlErr?.errno === 3780 ||
          mysqlErr?.code === 'ER_CANT_CREATE_TABLE' ||
          mysqlErr?.code === 'ER_FK_INCOMPATIBLE_COLUMNS')
      ) {
        const withoutFk = sql
          .replace(
            /,?\s*CONSTRAINT\s+`?[a-zA-Z0-9_]+`?\s+FOREIGN\s+KEY\s*\([^)]+\)\s*REFERENCES\s+`?[a-zA-Z0-9_]+`?\s*\([^)]+\)(?:\s+ON\s+(?:DELETE|UPDATE)\s+(?:CASCADE|SET\s+NULL|RESTRICT|NO\s+ACTION))*/gi,
            ''
          )
          .replace(/,\s*\)/g, '\n)');
        await adapter.exec(withoutFk);
        return;
      }
      throw err;
    }
  };
  await tryExec(stmt);
}

export async function ensureMariaDbDatabaseAndSchema(
  cfg: MariaDbConfig,
  password: string
): Promise<MariaDbAdapter> {
  // Connect without database first to ensure target database exists if privileges allow
  const bootstrapConn = await mysql.createConnection({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password,
    connectTimeout: 6000,
    ssl: cfg.ssl ? { rejectUnauthorized: false } : undefined,
  });
  try {
    await bootstrapConn.query(
      `CREATE DATABASE IF NOT EXISTS \`${cfg.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
  } catch (err) {
    // Non-admin DB users may not have CREATE DATABASE privilege if DB already exists
    console.warn('CREATE DATABASE skipped (likely already exists or limited privileges):', err);
  } finally {
    await bootstrapConn.end();
  }

  const adapter = new MariaDbAdapter(cfg, password);
  try {
    const statements = getMariaDbSchemaSql()
      .split(';')
      .map((s) => s.trim())
      .filter(
        (s) =>
          s.length > 0 &&
          !s.startsWith('--') &&
          !s.toUpperCase().startsWith('CREATE DATABASE') &&
          !s.toUpperCase().startsWith('USE ')
      );
    for (const stmt of statements) {
      await execMariaDbDdlSafe(adapter, stmt);
    }
    await ensureSchemaUpgrades(adapter);
    lastMariaDbStartupError = null;
    return adapter;
  } catch (err) {
    await adapter.close().catch(() => {});
    throw err;
  }
}

const LEGACY_ROLE_PERMS: Record<string, string[]> = {
  admin: [
    'documents.read',
    'documents.read_all',
    'documents.write',
    'documents.delete',
    'documents.assign',
    'documents.manage_all',
    'calendar.read',
    'calendar.write',
    'users.manage',
    'groups.manage',
    'ai.manage',
    'settings.manage',
  ],
  editor: [
    'documents.read',
    'documents.write',
    'documents.delete',
    'documents.assign',
    'calendar.read',
    'calendar.write',
  ],
  viewer: ['documents.read', 'calendar.read'],
  auditor: ['documents.read', 'documents.read_all', 'calendar.read'],
};

function deriveUsernameFromLegacyRow(email: string | null, displayName: string, id: number): string {
  const rawBase =
    (email && email.includes('@') ? email.split('@')[0] : email) ||
    displayName ||
    `user${id}`;
  const cleaned = rawBase
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '.')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 48);
  return cleaned.length >= 3 ? cleaned : `user_${id}`;
}

async function ensureSchemaUpgrades(adapter: DbAdapter): Promise<void> {
  if (adapter.driver === 'sqlite') {
    // 1. Upgrade legacy users table (email NOT NULL + role -> username NOT NULL UNIQUE, optional email, no role)
    const userCols = await adapter.query<{ name: string }>('PRAGMA table_info(users)');
    if (userCols.length > 0) {
      const userColNames = new Set(userCols.map((c) => c.name));
      if (!userColNames.has('username') || userColNames.has('role')) {
        const legacyUsers = await adapter.query<Record<string, unknown>>('SELECT * FROM users ORDER BY id ASC');
        const usedUsernames = new Set<string>();

        await adapter.exec('PRAGMA foreign_keys = OFF;');
        try {
          await adapter.exec(`
            CREATE TABLE users_v2 (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              username TEXT NOT NULL UNIQUE,
              email TEXT,
              display_name TEXT NOT NULL,
              password_hash TEXT NOT NULL,
              permissions_json TEXT NOT NULL DEFAULT '[]',
              is_active INTEGER NOT NULL DEFAULT 1,
              totp_enabled INTEGER NOT NULL DEFAULT 0,
              totp_secret TEXT,
              totp_recovery_hashes TEXT NOT NULL DEFAULT '[]',
              sso_provider_id INTEGER,
              sso_subject TEXT,
              created_at TEXT NOT NULL DEFAULT (datetime('now')),
              last_login_at TEXT
            );
          `);

          for (const u of legacyUsers) {
            const id = Number(u.id);
            const emailStr = typeof u.email === 'string' && u.email.trim() ? u.email.trim().toLowerCase() : null;
            const displayStr = typeof u.display_name === 'string' && u.display_name.trim() ? u.display_name.trim() : `Benutzer ${id}`;
            let candidate =
              typeof u.username === 'string' && u.username.trim().length >= 3
                ? u.username.trim().toLowerCase()
                : deriveUsernameFromLegacyRow(emailStr, displayStr, id);
            let suffix = 2;
            while (usedUsernames.has(candidate)) {
              candidate = `${candidate.slice(0, 42)}_${suffix++}`;
            }
            usedUsernames.add(candidate);

            // Fold legacy base role permissions into permissions_json so no user loses access
            const permSet = new Set<string>();
            try {
              const existingPerms = JSON.parse(String(u.permissions_json || '[]')) as string[];
              for (const p of existingPerms) permSet.add(p);
            } catch {
              // ignore
            }
            const legacyRole = typeof u.role === 'string' ? u.role.toLowerCase() : '';
            if (legacyRole && LEGACY_ROLE_PERMS[legacyRole]) {
              for (const p of LEGACY_ROLE_PERMS[legacyRole]) permSet.add(p);
            }

            await adapter.run(
              `INSERT INTO users_v2
                (id, username, email, display_name, password_hash, permissions_json, is_active, totp_enabled, totp_secret, totp_recovery_hashes, sso_provider_id, sso_subject, created_at, last_login_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                id,
                candidate,
                emailStr,
                displayStr,
                String(u.password_hash || ''),
                JSON.stringify(Array.from(permSet)),
                Number(u.is_active ?? 1),
                Number(u.totp_enabled ?? 0),
                u.totp_secret ?? null,
                String(u.totp_recovery_hashes || '[]'),
                u.sso_provider_id ?? null,
                u.sso_subject ?? null,
                String(u.created_at || new Date().toISOString()),
                u.last_login_at ?? null,
              ]
            );
          }

          await adapter.exec('DROP TABLE users;');
          await adapter.exec('ALTER TABLE users_v2 RENAME TO users;');
        } finally {
          await adapter.exec('PRAGMA foreign_keys = ON;');
        }
      }
    }

    // 2. Upgrade sso_providers (add default_group_id if missing)
    const ssoCols = await adapter.query<{ name: string }>('PRAGMA table_info(sso_providers)');
    if (ssoCols.length > 0) {
      const ssoNames = new Set(ssoCols.map((c) => c.name));
      if (!ssoNames.has('default_group_id')) {
        await adapter.exec(
          'ALTER TABLE sso_providers ADD COLUMN default_group_id INTEGER REFERENCES user_groups(id) ON DELETE SET NULL'
        );
      }
      if (!ssoNames.has('client_secret_enc')) {
        await adapter.exec("ALTER TABLE sso_providers ADD COLUMN client_secret_enc TEXT NOT NULL DEFAULT ''");
      }
    }

    // 2a. Upgrade sessions table for OIDC RP-Initiated Logout metadata
    const sessionCols = await adapter.query<{ name: string }>('PRAGMA table_info(sessions)');
    if (sessionCols.length > 0) {
      const sessionNames = new Set(sessionCols.map((c) => c.name));
      if (!sessionNames.has('sso_provider_id')) {
        await adapter.exec(
          'ALTER TABLE sessions ADD COLUMN sso_provider_id INTEGER REFERENCES sso_providers(id) ON DELETE SET NULL'
        );
      }
      if (!sessionNames.has('sso_id_token_enc')) {
        await adapter.exec('ALTER TABLE sessions ADD COLUMN sso_id_token_enc TEXT');
      }
    }

    // 2b. Ensure calendar_sync_sources has encrypted password column
    const calSyncCols = await adapter.query<{ name: string }>('PRAGMA table_info(calendar_sync_sources)');
    if (calSyncCols.length > 0) {
      const calSyncNames = new Set(calSyncCols.map((c) => c.name));
      if (!calSyncNames.has('auth_password_enc')) {
        await adapter.exec(
          "ALTER TABLE calendar_sync_sources ADD COLUMN auth_password_enc TEXT NOT NULL DEFAULT ''"
        );
      }
    }

    // 3. Upgrade calendar_events for external sync columns
    const cols = await adapter.query<{ name: string }>('PRAGMA table_info(calendar_events)');
    if (cols.length > 0) {
      const names = new Set(cols.map((c) => c.name));
      if (!names.has('external_uid')) {
        await adapter.exec('ALTER TABLE calendar_events ADD COLUMN external_uid TEXT');
      }
      if (!names.has('sync_source_id')) {
        await adapter.exec(
          'ALTER TABLE calendar_events ADD COLUMN sync_source_id INTEGER REFERENCES calendar_sync_sources(id) ON DELETE CASCADE'
        );
      }
      if (!names.has('external_source_name')) {
        await adapter.exec('ALTER TABLE calendar_events ADD COLUMN external_source_name TEXT');
      }
      await adapter.exec(
        'CREATE INDEX IF NOT EXISTS idx_calendar_sync_source ON calendar_events(sync_source_id)'
      );
    }

    // 4. Upgrade document_permissions for independent can_read / can_write / can_delete flags
    const dpCols = await adapter.query<{ name: string }>('PRAGMA table_info(document_permissions)');
    let upgradedAclCols = false;
    if (dpCols.length > 0) {
      const dpNames = new Set(dpCols.map((c) => c.name));
      if (!dpNames.has('can_read')) {
        await adapter.exec('ALTER TABLE document_permissions ADD COLUMN can_read INTEGER NOT NULL DEFAULT 1');
        upgradedAclCols = true;
      }
      if (!dpNames.has('can_write')) {
        await adapter.exec('ALTER TABLE document_permissions ADD COLUMN can_write INTEGER NOT NULL DEFAULT 0');
        upgradedAclCols = true;
      }
      if (!dpNames.has('can_delete')) {
        await adapter.exec('ALTER TABLE document_permissions ADD COLUMN can_delete INTEGER NOT NULL DEFAULT 0');
        upgradedAclCols = true;
      }
      if (upgradedAclCols) {
        await adapter.exec(`
          UPDATE document_permissions
          SET
            can_read = 1,
            can_write = CASE WHEN access_level IN ('write', 'admin') THEN 1 ELSE 0 END,
            can_delete = CASE WHEN access_level = 'admin' THEN 1 ELSE 0 END
        `);
      }
    }

    // 5. Ensure existing admin groups carry documents.read_all, documents.manage_all & documents.share,
    //    and on first ACL upgrade ensure Buchhaltung receives documents.read_all & existing admins/assigners get documents.share
    const groups = await adapter.query<{ id: number; name: string; permissions_json: string }>(
      'SELECT id, name, permissions_json FROM user_groups'
    );
    for (const g of groups) {
      try {
        const list = JSON.parse(g.permissions_json || '[]') as string[];
        const s = new Set(list);
        if (list.includes('settings.manage') && list.includes('users.manage')) {
          s.add('documents.read_all');
          s.add('documents.manage_all');
          s.add('documents.share');
        }
        if (upgradedAclCols) {
          if (list.includes('documents.assign') || list.includes('documents.manage_all')) {
            s.add('documents.share');
          }
          if (g.name.toLowerCase() === 'buchhaltung') {
            s.add('documents.read_all');
            s.add('documents.share');
          }
        }
        if (s.size !== list.length) {
          await adapter.run('UPDATE user_groups SET permissions_json = ? WHERE id = ?', [
            JSON.stringify(Array.from(s)),
            g.id,
          ]);
        }
      } catch {
        // ignore
      }
    }
    if (upgradedAclCols) {
      const allUsers = await adapter.query<{ id: number; permissions_json: string }>(
        'SELECT id, permissions_json FROM users'
      );
      for (const u of allUsers) {
        try {
          const list = JSON.parse(u.permissions_json || '[]') as string[];
          if (
            (list.includes('documents.manage_all') || list.includes('documents.assign')) &&
            !list.includes('documents.share')
          ) {
            list.push('documents.share');
            await adapter.run('UPDATE users SET permissions_json = ? WHERE id = ?', [
              JSON.stringify(list),
              u.id,
            ]);
          }
        } catch {
          // ignore
        }
      }
    }

    // 6. Ensure correspondents.description exists on legacy SQLite databases
    const corrCols = await adapter.query<{ name: string }>('PRAGMA table_info(correspondents)');
    if (corrCols.length > 0) {
      const corrNames = new Set(corrCols.map((c) => c.name));
      if (!corrNames.has('description')) {
        await adapter.exec("ALTER TABLE correspondents ADD COLUMN description TEXT NOT NULL DEFAULT ''");
      }
    }

    // 7. Ensure calendar_categories exists and contains defaults + any existing event categories
    await adapter.exec(`
      CREATE TABLE IF NOT EXISTS calendar_categories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        color TEXT NOT NULL DEFAULT '#0f766e',
        description TEXT NOT NULL DEFAULT ''
      );
    `);
    await seedDefaultCalendarCategories(adapter);

    // 8. Ensure documents.archive_filename & archive_size exist for searchable archival PDFs
    const docCols = await adapter.query<{ name: string }>('PRAGMA table_info(documents)');
    if (docCols.length > 0) {
      const docNames = new Set(docCols.map((c) => c.name));
      if (!docNames.has('archive_filename')) {
        await adapter.exec('ALTER TABLE documents ADD COLUMN archive_filename TEXT');
      }
      if (!docNames.has('archive_size')) {
        await adapter.exec('ALTER TABLE documents ADD COLUMN archive_size INTEGER NOT NULL DEFAULT 0');
      }
      if (!docNames.has('deleted_at')) {
        await adapter.exec('ALTER TABLE documents ADD COLUMN deleted_at TEXT');
      }
      if (!docNames.has('deleted_by')) {
        await adapter.exec(
          'ALTER TABLE documents ADD COLUMN deleted_by INTEGER REFERENCES users(id) ON DELETE SET NULL'
        );
      }
    }

    // 9. Ensure email_accounts has inline invoice/document email-to-PDF detection settings
    const mailCols = await adapter.query<{ name: string }>('PRAGMA table_info(email_accounts)');
    if (mailCols.length > 0) {
      const mailNames = new Set(mailCols.map((c) => c.name));
      if (!mailNames.has('save_matching_email_as_pdf')) {
        await adapter.exec(
          'ALTER TABLE email_accounts ADD COLUMN save_matching_email_as_pdf INTEGER NOT NULL DEFAULT 0'
        );
      }
      if (!mailNames.has('email_pdf_senders')) {
        await adapter.exec("ALTER TABLE email_accounts ADD COLUMN email_pdf_senders TEXT NOT NULL DEFAULT ''");
      }
      if (!mailNames.has('email_pdf_keywords')) {
        await adapter.exec(
          "ALTER TABLE email_accounts ADD COLUMN email_pdf_keywords TEXT NOT NULL DEFAULT 'Rechnung, Invoice, Beleg, Quittung, Gutschrift, Zahlungsbeleg, Bestellbestätigung, Abrechnung, Mahnung, Zahlungserinnerung'"
        );
      }
      if (!mailNames.has('imap_password_enc')) {
        await adapter.exec("ALTER TABLE email_accounts ADD COLUMN imap_password_enc TEXT NOT NULL DEFAULT ''");
      }
      if (!mailNames.has('managed_by_admin')) {
        await adapter.exec('ALTER TABLE email_accounts ADD COLUMN managed_by_admin INTEGER NOT NULL DEFAULT 0');
      }
      if (!mailNames.has('locked_fields_json')) {
        await adapter.exec("ALTER TABLE email_accounts ADD COLUMN locked_fields_json TEXT NOT NULL DEFAULT '[]'");
      }
      if (!mailNames.has('created_by_admin_id')) {
        await adapter.exec('ALTER TABLE email_accounts ADD COLUMN created_by_admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL');
      }
      if (!mailNames.has('imap_tag')) {
        await adapter.exec("ALTER TABLE email_accounts ADD COLUMN imap_tag TEXT NOT NULL DEFAULT ''");
      }
      if (!mailNames.has('skip_imap_tags')) {
        await adapter.exec("ALTER TABLE email_accounts ADD COLUMN skip_imap_tags TEXT NOT NULL DEFAULT ''");
      }
    }

    // 10. Ensure permanent tamper-proof email_processed_messages ledger exists
    await adapter.exec(`
      CREATE TABLE IF NOT EXISTS email_processed_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id INTEGER NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
        owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        message_fingerprint TEXT NOT NULL,
        message_id_header TEXT NOT NULL DEFAULT '',
        last_uid_key TEXT NOT NULL DEFAULT '',
        legacy_uid_key TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'processed',
        first_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
        last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(account_id, message_fingerprint)
      );
      CREATE INDEX IF NOT EXISTS idx_epm_account_uid ON email_processed_messages(account_id, last_uid_key);
      CREATE INDEX IF NOT EXISTS idx_epm_account_legacy_uid ON email_processed_messages(account_id, legacy_uid_key);
    `);

    // 11. Ensure user_pdf_passwords exists for per-user encrypted PDF unlock password lists (max 10/user)
    await adapter.exec(`
      CREATE TABLE IF NOT EXISTS user_pdf_passwords (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        label TEXT NOT NULL DEFAULT '',
        password_enc TEXT NOT NULL,
        password_fingerprint TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        last_used_at TEXT,
        use_count INTEGER NOT NULL DEFAULT 0,
        UNIQUE(user_id, password_fingerprint)
      );
      CREATE INDEX IF NOT EXISTS idx_user_pdf_passwords_user ON user_pdf_passwords(user_id);
    `);

    // 12. Ensure user-scoped taxonomy columns & personal link table exist
    for (const taxTable of ['correspondents', 'document_types', 'tags'] as const) {
      const cols = await adapter.query<{ name: string }>(`PRAGMA table_info(${taxTable})`);
      if (cols.length > 0 && !cols.some((c) => c.name === 'created_by')) {
        await adapter.exec(
          `ALTER TABLE ${taxTable} ADD COLUMN created_by INTEGER REFERENCES users(id) ON DELETE SET NULL`
        );
      }
    }
    await adapter.exec(`
      CREATE TABLE IF NOT EXISTS user_taxonomy_items (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK(kind IN ('correspondents', 'document_types', 'tags')),
        item_id INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (user_id, kind, item_id)
      );
      CREATE INDEX IF NOT EXISTS idx_user_taxonomy_items_kind_item ON user_taxonomy_items(kind, item_id);
    `);
    return;
  }

  // MariaDB idempotent schema upgrades for existing databases
  const userCols = await adapter.query<{ COLUMN_NAME: string }>(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users'`
  );
  const userColNames = new Set(userCols.map((c) => String(c.COLUMN_NAME).toLowerCase()));
  if (userColNames.size > 0 && !userColNames.has('username')) {
    await adapter.exec('ALTER TABLE users ADD COLUMN username VARCHAR(128) NULL AFTER id');
    const legacyUsers = await adapter.query<Record<string, unknown>>('SELECT * FROM users ORDER BY id ASC');
    const usedUsernames = new Set<string>();
    for (const u of legacyUsers) {
      const id = Number(u.id);
      const emailStr = typeof u.email === 'string' && u.email.trim() ? u.email.trim().toLowerCase() : null;
      const displayStr = typeof u.display_name === 'string' ? u.display_name : `user_${id}`;
      let candidate = deriveUsernameFromLegacyRow(emailStr, displayStr, id);
      let suffix = 2;
      while (usedUsernames.has(candidate)) {
        candidate = `${candidate.slice(0, 42)}_${suffix++}`;
      }
      usedUsernames.add(candidate);
      const permSet = new Set<string>();
      try {
        for (const p of JSON.parse(String(u.permissions_json || '[]')) as string[]) permSet.add(p);
      } catch {
        // ignore
      }
      const legacyRole = typeof u.role === 'string' ? u.role.toLowerCase() : '';
      if (legacyRole && LEGACY_ROLE_PERMS[legacyRole]) {
        for (const p of LEGACY_ROLE_PERMS[legacyRole]) permSet.add(p);
      }
      await adapter.run('UPDATE users SET username = ?, permissions_json = ? WHERE id = ?', [
        candidate,
        JSON.stringify(Array.from(permSet)),
        id,
      ]);
    }
    await adapter.exec('ALTER TABLE users MODIFY COLUMN username VARCHAR(128) NOT NULL');
    await adapter.exec('ALTER TABLE users ADD UNIQUE KEY uq_users_username (username)');
    await adapter.exec('ALTER TABLE users MODIFY COLUMN email VARCHAR(255) NULL');
    if (userColNames.has('role')) {
      await adapter.exec('ALTER TABLE users DROP COLUMN role');
    }
  }

  const ssoCols = await adapter.query<{ COLUMN_NAME: string }>(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sso_providers'`
  );
  const ssoNames = new Set(ssoCols.map((c) => String(c.COLUMN_NAME).toLowerCase()));
  if (ssoNames.size > 0) {
    if (!ssoNames.has('default_group_id')) {
      await adapter.exec('ALTER TABLE sso_providers ADD COLUMN default_group_id BIGINT NULL');
    }
    if (!ssoNames.has('client_secret_enc')) {
      try {
        await adapter.exec("ALTER TABLE sso_providers ADD COLUMN client_secret_enc TEXT NOT NULL DEFAULT ''");
      } catch {
        await adapter.exec('ALTER TABLE sso_providers ADD COLUMN client_secret_enc TEXT NULL');
      }
    }
  }

  const sessionColsMaria = await adapter.query<{ COLUMN_NAME: string }>(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sessions'`
  );
  const sessionNamesMaria = new Set(sessionColsMaria.map((c) => String(c.COLUMN_NAME).toLowerCase()));
  if (sessionNamesMaria.size > 0) {
    if (!sessionNamesMaria.has('sso_provider_id')) {
      await adapter.exec('ALTER TABLE sessions ADD COLUMN sso_provider_id BIGINT NULL');
    }
    if (!sessionNamesMaria.has('sso_id_token_enc')) {
      await adapter.exec('ALTER TABLE sessions ADD COLUMN sso_id_token_enc LONGTEXT NULL');
    }
  }

  const calSyncColsMaria = await adapter.query<{ COLUMN_NAME: string }>(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'calendar_sync_sources'`
  );
  const calSyncNamesMaria = new Set(calSyncColsMaria.map((c) => String(c.COLUMN_NAME).toLowerCase()));
  if (calSyncNamesMaria.size > 0 && !calSyncNamesMaria.has('auth_password_enc')) {
    try {
      await adapter.exec(
        "ALTER TABLE calendar_sync_sources ADD COLUMN auth_password_enc TEXT NOT NULL DEFAULT ''"
      );
    } catch {
      await adapter.exec('ALTER TABLE calendar_sync_sources ADD COLUMN auth_password_enc TEXT NULL');
    }
  }

  const cols = await adapter.query<{ COLUMN_NAME: string }>(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'calendar_events'`
  );
  const names = new Set(cols.map((c) => String(c.COLUMN_NAME).toLowerCase()));
  if (!names.has('external_uid')) {
    await adapter.exec('ALTER TABLE calendar_events ADD COLUMN external_uid VARCHAR(255) NULL');
  }
  if (!names.has('sync_source_id')) {
    await adapter.exec('ALTER TABLE calendar_events ADD COLUMN sync_source_id BIGINT NULL');
  }
  if (!names.has('external_source_name')) {
    await adapter.exec('ALTER TABLE calendar_events ADD COLUMN external_source_name VARCHAR(255) NULL');
  }

  const dpCols = await adapter.query<{ COLUMN_NAME: string }>(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'document_permissions'`
  );
  const dpNames = new Set(dpCols.map((c) => String(c.COLUMN_NAME).toLowerCase()));
  let upgradedMariaAcl = false;
  if (dpNames.size > 0) {
    if (!dpNames.has('can_read')) {
      await adapter.exec('ALTER TABLE document_permissions ADD COLUMN can_read TINYINT(1) NOT NULL DEFAULT 1');
      upgradedMariaAcl = true;
    }
    if (!dpNames.has('can_write')) {
      await adapter.exec('ALTER TABLE document_permissions ADD COLUMN can_write TINYINT(1) NOT NULL DEFAULT 0');
      upgradedMariaAcl = true;
    }
    if (!dpNames.has('can_delete')) {
      await adapter.exec('ALTER TABLE document_permissions ADD COLUMN can_delete TINYINT(1) NOT NULL DEFAULT 0');
      upgradedMariaAcl = true;
    }
    if (upgradedMariaAcl) {
      await adapter.exec(`
        UPDATE document_permissions
        SET
          can_read = 1,
          can_write = CASE WHEN access_level IN ('write', 'admin') THEN 1 ELSE 0 END,
          can_delete = CASE WHEN access_level = 'admin' THEN 1 ELSE 0 END
      `);
    }
  }

  const corrColsMaria = await adapter.query<{ COLUMN_NAME: string }>(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'correspondents'`
  );
  const corrColNamesMaria = new Set(corrColsMaria.map((c) => String(c.COLUMN_NAME).toLowerCase()));
  if (corrColNamesMaria.size > 0 && !corrColNamesMaria.has('description')) {
    await adapter.exec(
      "ALTER TABLE correspondents ADD COLUMN description VARCHAR(300) NOT NULL DEFAULT ''"
    );
  }

  await adapter.exec(`
    CREATE TABLE IF NOT EXISTS calendar_categories (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(128) NOT NULL UNIQUE,
      color VARCHAR(32) NOT NULL DEFAULT '#0f766e',
      description VARCHAR(300) NOT NULL DEFAULT ''
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await seedDefaultCalendarCategories(adapter);

  const docColsMaria = await adapter.query<{ COLUMN_NAME: string }>(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'documents'`
  );
  const docColNamesMaria = new Set(docColsMaria.map((c) => String(c.COLUMN_NAME).toLowerCase()));
  if (docColNamesMaria.size > 0) {
    if (!docColNamesMaria.has('archive_filename')) {
      await adapter.exec('ALTER TABLE documents ADD COLUMN archive_filename VARCHAR(512) NULL');
    }
    if (!docColNamesMaria.has('archive_size')) {
      await adapter.exec('ALTER TABLE documents ADD COLUMN archive_size BIGINT NOT NULL DEFAULT 0');
    }
    if (!docColNamesMaria.has('deleted_at')) {
      await adapter.exec('ALTER TABLE documents ADD COLUMN deleted_at DATETIME NULL');
    }
    if (!docColNamesMaria.has('deleted_by')) {
      await adapter.exec('ALTER TABLE documents ADD COLUMN deleted_by BIGINT NULL');
    }
  }

  const mailColsMaria = await adapter.query<{ COLUMN_NAME: string }>(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'email_accounts'`
  );
  const mailColNamesMaria = new Set(mailColsMaria.map((c) => String(c.COLUMN_NAME).toLowerCase()));
  if (mailColNamesMaria.size > 0) {
    if (!mailColNamesMaria.has('save_matching_email_as_pdf')) {
      await adapter.exec(
        'ALTER TABLE email_accounts ADD COLUMN save_matching_email_as_pdf TINYINT(1) NOT NULL DEFAULT 0'
      );
    }
    if (!mailColNamesMaria.has('email_pdf_senders')) {
      try {
        await adapter.exec("ALTER TABLE email_accounts ADD COLUMN email_pdf_senders TEXT NOT NULL DEFAULT ''");
      } catch {
        await adapter.exec('ALTER TABLE email_accounts ADD COLUMN email_pdf_senders TEXT NULL');
        await adapter.run("UPDATE email_accounts SET email_pdf_senders = '' WHERE email_pdf_senders IS NULL");
        await adapter
          .exec('ALTER TABLE email_accounts MODIFY COLUMN email_pdf_senders TEXT NOT NULL')
          .catch(() => {});
      }
    }
    if (!mailColNamesMaria.has('email_pdf_keywords')) {
      await adapter.exec('ALTER TABLE email_accounts ADD COLUMN email_pdf_keywords TEXT NULL');
      await adapter.run(
        'UPDATE email_accounts SET email_pdf_keywords = ? WHERE email_pdf_keywords IS NULL',
        [
          'Rechnung, Invoice, Beleg, Quittung, Gutschrift, Zahlungsbeleg, Bestellbestätigung, Abrechnung, Mahnung, Zahlungserinnerung',
        ]
      );
      await adapter
        .exec('ALTER TABLE email_accounts MODIFY COLUMN email_pdf_keywords TEXT NOT NULL')
        .catch(() => {});
    }
    if (!mailColNamesMaria.has('imap_password_enc')) {
      try {
        await adapter.exec(
          "ALTER TABLE email_accounts ADD COLUMN imap_password_enc TEXT NOT NULL DEFAULT ''"
        );
      } catch {
        await adapter.exec('ALTER TABLE email_accounts ADD COLUMN imap_password_enc TEXT NULL');
      }
    }
    if (!mailColNamesMaria.has('managed_by_admin')) {
      await adapter.exec('ALTER TABLE email_accounts ADD COLUMN managed_by_admin TINYINT(1) NOT NULL DEFAULT 0');
    }
    if (!mailColNamesMaria.has('locked_fields_json')) {
      try {
        await adapter.exec("ALTER TABLE email_accounts ADD COLUMN locked_fields_json TEXT NOT NULL DEFAULT '[]'");
      } catch {
        await adapter.exec('ALTER TABLE email_accounts ADD COLUMN locked_fields_json TEXT NULL');
        await adapter.run("UPDATE email_accounts SET locked_fields_json = '[]' WHERE locked_fields_json IS NULL");
      }
    }
    if (!mailColNamesMaria.has('created_by_admin_id')) {
      await adapter.exec('ALTER TABLE email_accounts ADD COLUMN created_by_admin_id BIGINT NULL');
    }
    if (!mailColNamesMaria.has('imap_tag')) {
      await adapter.exec("ALTER TABLE email_accounts ADD COLUMN imap_tag VARCHAR(128) NOT NULL DEFAULT ''");
    }
    if (!mailColNamesMaria.has('skip_imap_tags')) {
      await adapter.exec("ALTER TABLE email_accounts ADD COLUMN skip_imap_tags VARCHAR(512) NOT NULL DEFAULT ''");
    }
  }

  const mariaAdapter = adapter instanceof MariaDbAdapter ? adapter : null;
  const runMariaDdl = (sql: string) =>
    mariaAdapter ? execMariaDbDdlSafe(mariaAdapter, sql) : adapter.exec(sql);

  await runMariaDdl(`
    CREATE TABLE IF NOT EXISTS email_processed_messages (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      account_id BIGINT NOT NULL,
      owner_id BIGINT NOT NULL,
      message_fingerprint VARCHAR(128) NOT NULL,
      message_id_header VARCHAR(512) NOT NULL DEFAULT '',
      last_uid_key VARCHAR(255) NOT NULL DEFAULT '',
      legacy_uid_key VARCHAR(255) NOT NULL DEFAULT '',
      status VARCHAR(32) NOT NULL DEFAULT 'processed',
      first_seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_epm_acc_fp (account_id, message_fingerprint),
      CONSTRAINT fk_epm_account FOREIGN KEY (account_id) REFERENCES email_accounts(id) ON DELETE CASCADE,
      CONSTRAINT fk_epm_owner FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE,
      INDEX idx_epm_account_uid (account_id, last_uid_key),
      INDEX idx_epm_account_legacy_uid (account_id, legacy_uid_key)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await runMariaDdl(`
    CREATE TABLE IF NOT EXISTS user_pdf_passwords (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      user_id BIGINT NOT NULL,
      label VARCHAR(120) NOT NULL DEFAULT '',
      password_enc TEXT NOT NULL,
      password_fingerprint VARCHAR(128) NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_used_at VARCHAR(64) NULL,
      use_count INT NOT NULL DEFAULT 0,
      UNIQUE KEY uq_upp_user_fp (user_id, password_fingerprint),
      CONSTRAINT fk_upp_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      INDEX idx_upp_user (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  for (const taxTable of ['correspondents', 'document_types', 'tags'] as const) {
    const taxCols = await adapter.query<{ COLUMN_NAME: string }>(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
      [taxTable]
    );
    const taxColNames = new Set(taxCols.map((c) => String(c.COLUMN_NAME).toLowerCase()));
    if (taxColNames.size > 0 && !taxColNames.has('created_by')) {
      await adapter.exec(`ALTER TABLE \`${taxTable}\` ADD COLUMN created_by BIGINT NULL`);
    }
  }

  await runMariaDdl(`
    CREATE TABLE IF NOT EXISTS user_taxonomy_items (
      user_id BIGINT NOT NULL,
      kind VARCHAR(32) NOT NULL,
      item_id BIGINT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, kind, item_id),
      CONSTRAINT fk_uti_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      INDEX idx_uti_kind_item (kind, item_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  // Ensure existing MariaDB TEXT/LONGTEXT columns carry safe defaults so strict-mode INSERTs never fail
  // (fixes ER_NO_DEFAULT_FOR_FIELD e.g. "Field 'totp_recovery_hashes' doesn't have a default value")
  const textDefaultFixes: ReadonlyArray<{
    table: string;
    column: string;
    sqlType: 'TEXT' | 'LONGTEXT';
    defaultValue: string;
  }> = [
    { table: 'users', column: 'permissions_json', sqlType: 'LONGTEXT', defaultValue: '[]' },
    { table: 'users', column: 'totp_recovery_hashes', sqlType: 'LONGTEXT', defaultValue: '[]' },
    { table: 'passkeys', column: 'transports_json', sqlType: 'TEXT', defaultValue: '[]' },
    { table: 'user_groups', column: 'description', sqlType: 'TEXT', defaultValue: '' },
    { table: 'user_groups', column: 'permissions_json', sqlType: 'LONGTEXT', defaultValue: '[]' },
    { table: 'document_types', column: 'description', sqlType: 'TEXT', defaultValue: '' },
    { table: 'documents', column: 'ocr_raw_text', sqlType: 'LONGTEXT', defaultValue: '' },
    { table: 'documents', column: 'ocr_verified_text', sqlType: 'LONGTEXT', defaultValue: '' },
    { table: 'documents', column: 'ocr_verification_notes', sqlType: 'TEXT', defaultValue: '' },
    { table: 'documents', column: 'ai_summary', sqlType: 'TEXT', defaultValue: '' },
    { table: 'sso_providers', column: 'client_secret_enc', sqlType: 'TEXT', defaultValue: '' },
    { table: 'calendar_sync_sources', column: 'auth_password_enc', sqlType: 'TEXT', defaultValue: '' },
    { table: 'calendar_sync_sources', column: 'last_sync_message', sqlType: 'TEXT', defaultValue: '' },
    { table: 'calendar_events', column: 'description', sqlType: 'TEXT', defaultValue: '' },
    { table: 'async_jobs', column: 'payload_json', sqlType: 'LONGTEXT', defaultValue: '{}' },
    { table: 'async_jobs', column: 'result_summary', sqlType: 'TEXT', defaultValue: '' },
    { table: 'async_jobs', column: 'error_message', sqlType: 'TEXT', defaultValue: '' },
    { table: 'email_accounts', column: 'imap_password_enc', sqlType: 'TEXT', defaultValue: '' },
    { table: 'email_accounts', column: 'folder', sqlType: 'TEXT', defaultValue: 'INBOX' },
    { table: 'email_accounts', column: 'locked_fields_json', sqlType: 'TEXT', defaultValue: '[]' },
    { table: 'email_accounts', column: 'sender_filter', sqlType: 'TEXT', defaultValue: '' },
    { table: 'email_accounts', column: 'subject_filter', sqlType: 'TEXT', defaultValue: '' },
    { table: 'email_accounts', column: 'email_pdf_senders', sqlType: 'TEXT', defaultValue: '' },
    { table: 'email_accounts', column: 'email_pdf_keywords', sqlType: 'TEXT', defaultValue: '' },
    { table: 'email_accounts', column: 'last_poll_message', sqlType: 'TEXT', defaultValue: '' },
    { table: 'email_import_logs', column: 'document_ids_json', sqlType: 'TEXT', defaultValue: '[]' },
    { table: 'email_import_logs', column: 'notes', sqlType: 'TEXT', defaultValue: '' },
    { table: 'api_keys', column: 'scopes_json', sqlType: 'TEXT', defaultValue: '[]' },
  ];

  const existingMeta = await adapter.query<{
    TABLE_NAME: string;
    COLUMN_NAME: string;
    DATA_TYPE: string;
    IS_NULLABLE: string;
    COLUMN_DEFAULT: string | null;
  }>(
    `SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE, IS_NULLABLE, COLUMN_DEFAULT
     FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()`
  );
  const metaMap = new Map<string, { dataType: string; isNullable: boolean; hasDefault: boolean }>();
  for (const row of existingMeta) {
    metaMap.set(`${String(row.TABLE_NAME).toLowerCase()}.${String(row.COLUMN_NAME).toLowerCase()}`, {
      dataType: String(row.DATA_TYPE || '').toLowerCase(),
      isNullable: String(row.IS_NULLABLE).toUpperCase() === 'YES',
      hasDefault: row.COLUMN_DEFAULT !== null && row.COLUMN_DEFAULT !== undefined,
    });
  }

  // Widen legacy VARCHAR(255) email_accounts.folder to TEXT so multiple monitored IMAP folders fit safely
  const folderMeta = metaMap.get('email_accounts.folder');
  if (folderMeta && folderMeta.dataType === 'varchar') {
    try {
      await adapter.exec(
        "ALTER TABLE `email_accounts` MODIFY COLUMN `folder` TEXT NOT NULL DEFAULT 'INBOX'"
      );
    } catch {
      try {
        await adapter.exec('ALTER TABLE `email_accounts` MODIFY COLUMN `folder` TEXT NULL');
      } catch {
        // Ignore if database user lacks ALTER permissions
      }
    }
  }

  for (const fix of textDefaultFixes) {
    const info = metaMap.get(`${fix.table}.${fix.column}`);
    if (!info || info.hasDefault || info.isNullable) continue;
    const escapedDefault = fix.defaultValue.replace(/'/g, "''");
    try {
      await adapter.exec(
        `ALTER TABLE \`${fix.table}\` MODIFY COLUMN \`${fix.column}\` ${fix.sqlType} NOT NULL DEFAULT '${escapedDefault}'`
      );
    } catch {
      // Fallback for MySQL servers that disallow DEFAULT on TEXT/LONGTEXT columns
      await adapter
        .exec(`ALTER TABLE \`${fix.table}\` MODIFY COLUMN \`${fix.column}\` ${fix.sqlType} NULL`)
        .catch(() => {});
    }
  }
}

const DEFAULT_CALENDAR_CATEGORIES: ReadonlyArray<{
  name: string;
  color: string;
  description: string;
}> = [
  { name: 'Zahlungsfrist', color: '#d97706', description: 'Rechnungs- und Überweisungsfristen' },
  { name: 'Kündigungsfrist', color: '#dc2626', description: 'Vertrags- und Kündigungsstichtage' },
  { name: 'Behördenfrist', color: '#7c3aed', description: 'Finanzamt, Bescheide und Einspruchsfristen' },
  { name: 'Termin', color: '#0f766e', description: 'Allgemeine dokumentbezogene Termine' },
  { name: 'Wiedervorlage', color: '#2563eb', description: 'Erinnerungen und Prüfungs-Wiedervorlagen' },
];

async function seedDefaultCalendarCategories(adapter: DbAdapter): Promise<void> {
  const countRow = await adapter.get<{ count: number }>(
    'SELECT COUNT(*) as count FROM calendar_categories'
  );
  if (!countRow || Number(countRow.count) === 0) {
    for (const cat of DEFAULT_CALENDAR_CATEGORIES) {
      const existing = await adapter.get<{ id: number }>(
        'SELECT id FROM calendar_categories WHERE LOWER(name) = LOWER(?)',
        [cat.name]
      );
      if (!existing) {
        await adapter.run(
          'INSERT INTO calendar_categories (name, color, description) VALUES (?, ?, ?)',
          [cat.name, cat.color, cat.description]
        );
      }
    }
  }

  // Ensure any category string already used on calendar_events is represented
  try {
    const usedCats = await adapter.query<{ category: string }>(
      "SELECT DISTINCT category FROM calendar_events WHERE category IS NOT NULL AND TRIM(category) <> ''"
    );
    for (const row of usedCats) {
      const clean = String(row.category || '').trim().slice(0, 60);
      if (!clean) continue;
      const existing = await adapter.get<{ id: number }>(
        'SELECT id FROM calendar_categories WHERE LOWER(name) = LOWER(?)',
        [clean]
      );
      if (!existing) {
        await adapter.run(
          'INSERT INTO calendar_categories (name, color, description) VALUES (?, ?, ?)',
          [clean, '#0f766e', '']
        );
      }
    }
  } catch {
    // calendar_events may not exist yet on fresh bootstrap
  }
}

export async function createSqliteAdapterForFile(filename?: string): Promise<SqliteAdapter> {
  const { fullPath } = resolveSafeSqlitePath(filename);
  const adapter = new SqliteAdapter(fullPath);
  // Ensure existing tables get upgraded cleanly before running SQLITE_SCHEMA indexes
  const existingTables = await adapter.query<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type='table'"
  );
  const tableSet = new Set(existingTables.map((t) => t.name));
  if (tableSet.has('calendar_events') && !tableSet.has('calendar_sync_sources')) {
    await adapter.exec(`
      CREATE TABLE IF NOT EXISTS calendar_sync_sources (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        source_type TEXT NOT NULL DEFAULT 'ics_url',
        url TEXT NOT NULL,
        sync_direction TEXT NOT NULL DEFAULT 'pull',
        auth_username TEXT NOT NULL DEFAULT '',
        auth_password_enc TEXT NOT NULL DEFAULT '',
        color TEXT NOT NULL DEFAULT '#4f46e5',
        auto_sync_minutes INTEGER NOT NULL DEFAULT 60,
        enabled INTEGER NOT NULL DEFAULT 1,
        last_synced_at TEXT,
        last_sync_status TEXT NOT NULL DEFAULT 'idle',
        last_sync_message TEXT NOT NULL DEFAULT '',
        last_event_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
  }
  if (tableSet.size > 0) {
    await ensureSchemaUpgrades(adapter);
  }
  await adapter.exec(SQLITE_SCHEMA);
  return adapter;
}

export async function testMariaDbConnection(
  rawCfg: Partial<MariaDbConfig>,
  overridePassword?: string
): Promise<{
  ok: true;
  version: string;
  latencyMs: number;
  databaseExists: boolean;
  existingTables: string[];
  userCount: number;
}> {
  const cfg = validateMariaDbConfig(rawCfg);
  const password = resolveMariaDbPassword(overridePassword);
  const start = Date.now();

  const conn = await mysql.createConnection({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password,
    connectTimeout: 5000,
    ssl: cfg.ssl ? { rejectUnauthorized: false } : undefined,
  });

  try {
    const [verRows] = await conn.query<mysql.RowDataPacket[]>('SELECT VERSION() AS version');
    const version = String(verRows[0]?.version || 'MariaDB');

    const [dbRows] = await conn.query<mysql.RowDataPacket[]>(
      'SELECT SCHEMA_NAME FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME = ?',
      [cfg.database]
    );
    const databaseExists = dbRows.length > 0;
    let existingTables: string[] = [];
    let userCount = 0;

    if (databaseExists) {
      const [tblRows] = await conn.query<mysql.RowDataPacket[]>(
        'SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ?',
        [cfg.database]
      );
      existingTables = tblRows.map((r) => String(r.TABLE_NAME));
      if (existingTables.includes('users')) {
        const [cntRows] = await conn.query<mysql.RowDataPacket[]>(
          `SELECT COUNT(*) AS cnt FROM \`${cfg.database}\`.users`
        );
        userCount = Number(cntRows[0]?.cnt || 0);
      }
    }

    return {
      ok: true,
      version,
      latencyMs: Date.now() - start,
      databaseExists,
      existingTables,
      userCount,
    };
  } finally {
    await conn.end();
  }
}

// Live delegating proxy so hot-switching between SQLite and MariaDB updates all route handlers cleanly
let activeAdapter: DbAdapter | null = null;

const liveDbProxy: DbAdapter = {
  get driver(): DbDriver {
    if (!activeAdapter) throw new Error('Database not initialized.');
    return activeAdapter.driver;
  },
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
    if (!activeAdapter) throw new Error('Database not initialized.');
    return activeAdapter.query<T>(sql, params);
  },
  get<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined> {
    if (!activeAdapter) throw new Error('Database not initialized.');
    return activeAdapter.get<T>(sql, params);
  },
  run(sql: string, params?: unknown[]): Promise<DbRunResult> {
    if (!activeAdapter) throw new Error('Database not initialized.');
    return activeAdapter.run(sql, params);
  },
  exec(sql: string): Promise<void> {
    if (!activeAdapter) throw new Error('Database not initialized.');
    return activeAdapter.exec(sql);
  },
  close(): Promise<void> {
    if (!activeAdapter) return Promise.resolve();
    return activeAdapter.close();
  },
};

function isTransientMariaDbError(err: unknown): boolean {
  const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
  return (
    code === 'ECONNREFUSED' ||
    code === 'ETIMEDOUT' ||
    code === 'EHOSTUNREACH' ||
    code === 'ENOTFOUND' ||
    code === 'ECONNRESET' ||
    code === 'PROTOCOL_CONNECTION_LOST' ||
    code === 'ER_CON_COUNT_ERROR'
  );
}

export async function initDatabase(): Promise<DbAdapter> {
  if (activeAdapter) return liveDbProxy;

  const persisted = loadPersistedDbConfig();
  const hasMariaDb = Boolean(persisted.mariadb.host && persisted.mariadb.user);

  if (persisted.activeDriver === 'mariadb' && hasMariaDb) {
    const maxAttempts = 4;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const password = resolveMariaDbPassword();
        activeAdapter = await ensureMariaDbDatabaseAndSchema(persisted.mariadb, password);
        lastMariaDbStartupError = null;
        return liveDbProxy;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        lastMariaDbStartupError = msg;
        if (attempt < maxAttempts && isTransientMariaDbError(err)) {
          console.warn(
            `MariaDB startup attempt ${attempt}/${maxAttempts} failed (${msg}), retrying in 2s...`
          );
          await new Promise((resolve) => setTimeout(resolve, 2000));
          continue;
        }
        console.error('MariaDB startup connection failed, falling back to SQLite:', err);
        break;
      }
    }
  }

  activeAdapter = await createSqliteAdapterForFile(persisted.sqliteFilename);
  return liveDbProxy;
}

export async function switchActiveDatabase(options: {
  driver: DbDriver;
  sqliteFilename?: string;
  mariadb?: Partial<MariaDbConfig>;
  mariadbPassword?: string;
}): Promise<DatabasePublicStatus> {
  const locks = getDbEnvLocks();
  const currentPersisted = loadPersistedDbConfig();

  if (locks.DB_DRIVER && options.driver !== currentPersisted.activeDriver) {
    throw new Error(
      `DB_DRIVER ist über eine Server-Umgebungsvariable fest auf „${currentPersisted.activeDriver}“ gesetzt und schreibgeschützt.`
    );
  }

  if (options.driver === 'mariadb') {
    const mergedMaria = validateMariaDbConfig({
      host: locks.MARIADB_HOST ? currentPersisted.mariadb.host : (options.mariadb?.host ?? currentPersisted.mariadb.host),
      port: locks.MARIADB_PORT ? currentPersisted.mariadb.port : (options.mariadb?.port ?? currentPersisted.mariadb.port),
      user: locks.MARIADB_USER ? currentPersisted.mariadb.user : (options.mariadb?.user ?? currentPersisted.mariadb.user),
      database: locks.MARIADB_DATABASE
        ? currentPersisted.mariadb.database
        : (options.mariadb?.database ?? currentPersisted.mariadb.database),
      ssl: locks.MARIADB_SSL ? currentPersisted.mariadb.ssl : (options.mariadb?.ssl ?? currentPersisted.mariadb.ssl),
    });
    const password = resolveMariaDbPassword(options.mariadbPassword);
    const nextAdapter = await ensureMariaDbDatabaseAndSchema(mergedMaria, password);

    const oldAdapter = activeAdapter;
    activeAdapter = nextAdapter;
    if (!locks.MARIADB_PASSWORD) {
      setRuntimeMariaDbPassword(options.mariadbPassword);
    }

    savePersistedDbConfig({
      activeDriver: 'mariadb',
      sqliteFilename: currentPersisted.sqliteFilename,
      mariadb: mergedMaria,
    });

    if (oldAdapter && oldAdapter !== nextAdapter) {
      await oldAdapter.close().catch(() => {});
    }
    return getDatabasePublicStatus();
  }

  const targetSqlite = locks.SQLITE_PATH
    ? currentPersisted.sqliteFilename
    : (options.sqliteFilename || currentPersisted.sqliteFilename);
  const safeSqlite = resolveSafeSqlitePath(targetSqlite);
  const nextAdapter = await createSqliteAdapterForFile(safeSqlite.filename);
  const oldAdapter = activeAdapter;
  activeAdapter = nextAdapter;

  savePersistedDbConfig({
    activeDriver: 'sqlite',
    sqliteFilename: safeSqlite.filename,
    mariadb: currentPersisted.mariadb,
  });

  if (oldAdapter && oldAdapter !== nextAdapter) {
    await oldAdapter.close().catch(() => {});
  }
  return getDatabasePublicStatus();
}

export function saveMariaDbProfileOnly(
  rawCfg: Partial<MariaDbConfig>,
  overridePassword?: string
): DatabasePublicStatus {
  const locks = getDbEnvLocks();
  const currentPersisted = loadPersistedDbConfig();
  const validated = validateMariaDbConfig({
    host: locks.MARIADB_HOST ? currentPersisted.mariadb.host : (rawCfg.host ?? currentPersisted.mariadb.host),
    port: locks.MARIADB_PORT ? currentPersisted.mariadb.port : (rawCfg.port ?? currentPersisted.mariadb.port),
    user: locks.MARIADB_USER ? currentPersisted.mariadb.user : (rawCfg.user ?? currentPersisted.mariadb.user),
    database: locks.MARIADB_DATABASE
      ? currentPersisted.mariadb.database
      : (rawCfg.database ?? currentPersisted.mariadb.database),
    ssl: locks.MARIADB_SSL ? currentPersisted.mariadb.ssl : (rawCfg.ssl ?? currentPersisted.mariadb.ssl),
  });
  if (!locks.MARIADB_PASSWORD) {
    setRuntimeMariaDbPassword(overridePassword);
  }
  savePersistedDbConfig({
    ...currentPersisted,
    mariadb: validated,
  });
  return getDatabasePublicStatus();
}

export function getDatabasePublicStatus(): DatabasePublicStatus {
  const locks = getDbEnvLocks();
  const persisted = loadPersistedDbConfig();
  const safeSqlite = resolveSafeSqlitePath(persisted.sqliteFilename);
  const sqliteExists = fs.existsSync(safeSqlite.fullPath);
  const sqliteSizeBytes = sqliteExists ? fs.statSync(safeSqlite.fullPath).size : 0;
  const mariadbPasswordFromEnv = locks.MARIADB_PASSWORD;
  const mariadbPasswordSet = Boolean(resolveMariaDbPassword());

  return {
    activeDriver: activeAdapter?.driver || persisted.activeDriver,
    configuredDriver: persisted.activeDriver,
    lastStartupError:
      activeAdapter?.driver !== persisted.activeDriver ? lastMariaDbStartupError : null,
    sqliteFilename: safeSqlite.filename,
    sqlitePath: `./data/${safeSqlite.filename}`,
    sqliteExists,
    sqliteSizeBytes,
    mariadb: persisted.mariadb,
    mariadbConfigured: Boolean(persisted.mariadb.host && persisted.mariadb.user),
    mariadbPasswordSet,
    mariadbPasswordFromEnv,
    envLocks: locks,
  };
}

export function getDb(): DbAdapter {
  if (!activeAdapter) {
    throw new Error('Database not initialized. Call initDatabase() first.');
  }
  return liveDbProxy;
}

function escapeMariaDbSqlValue(val: unknown): string {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : 'NULL';
  if (typeof val === 'boolean') return val ? '1' : '0';
  if (val instanceof Date) {
    return `'${val.toISOString().slice(0, 19).replace('T', ' ')}'`;
  }
  const str = String(val)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n');
  return `'${str}'`;
}

function escapeSqliteSqlValue(val: unknown): string {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : 'NULL';
  if (typeof val === 'boolean') return val ? '1' : '0';
  if (val instanceof Date) {
    return `'${val.toISOString().slice(0, 19).replace('T', ' ')}'`;
  }
  const str = String(val).replace(/'/g, "''");
  return `'${str}'`;
}

export async function exportMariaDbMigrationDump(db: DbAdapter): Promise<string> {
  const tables = [
    'user_groups',
    'correspondents',
    'document_types',
    'tags',
    'user_taxonomy_items',
    'calendar_categories',
    'sso_providers',
    'documents',
    'document_tags',
    'calendar_sync_sources',
    'calendar_events',
    'email_accounts',
    'email_import_logs',
    'email_processed_messages',
    'app_settings',
  ];

  const lines: string[] = [
    '-- Archivium SQLite -> MariaDB Migrations-Dump',
    `-- Generiert am ${new Date().toISOString()}`,
    '-- Hinweis: Benutzer-Passwort-Hashes, Sitzungen und 2FA-Secrets sind aus Sicherheitsgründen aus diesem SQL-Export ausgeschlossen.',
    '',
    'SET FOREIGN_KEY_CHECKS = 0;',
    '',
    getMariaDbSchemaSql(),
    '',
  ];

  for (const table of tables) {
    const rows = await db.query<Record<string, unknown>>(`SELECT * FROM ${table}`);
    if (rows.length === 0) continue;
    lines.push(`-- Daten für Tabelle \`${table}\` (${rows.length} Einträge)`);
    for (const row of rows) {
      const cols = Object.keys(row).map((c) => `\`${c}\``);
      const vals = Object.values(row).map((v) => escapeMariaDbSqlValue(v));
      lines.push(`INSERT INTO \`${table}\` (${cols.join(', ')}) VALUES (${vals.join(', ')});`);
    }
    lines.push('');
  }

  lines.push('SET FOREIGN_KEY_CHECKS = 1;');
  return lines.join('\n');
}

export async function exportSqliteMigrationDump(db: DbAdapter): Promise<string> {
  const tables = [
    'user_groups',
    'correspondents',
    'document_types',
    'tags',
    'user_taxonomy_items',
    'calendar_categories',
    'sso_providers',
    'documents',
    'document_tags',
    'calendar_sync_sources',
    'calendar_events',
    'email_accounts',
    'email_import_logs',
    'email_processed_messages',
    'app_settings',
  ];

  const lines: string[] = [
    '-- Archivium MariaDB -> SQLite Migrations-Dump',
    `-- Generiert am ${new Date().toISOString()}`,
    '-- Hinweis: Benutzer-Passwort-Hashes, Sitzungen und 2FA-Secrets sind aus Sicherheitsgründen aus diesem SQL-Export ausgeschlossen.',
    '',
    'PRAGMA foreign_keys = OFF;',
    'BEGIN TRANSACTION;',
    '',
    SQLITE_SCHEMA,
    '',
  ];

  for (const table of tables) {
    const rows = await db.query<Record<string, unknown>>(`SELECT * FROM ${table}`);
    if (rows.length === 0) continue;
    lines.push(`-- Daten für Tabelle "${table}" (${rows.length} Einträge)`);
    for (const row of rows) {
      const cols = Object.keys(row).map((c) => `"${c}"`);
      const vals = Object.values(row).map((v) => escapeSqliteSqlValue(v));
      lines.push(`INSERT OR REPLACE INTO "${table}" (${cols.join(', ')}) VALUES (${vals.join(', ')});`);
    }
    lines.push('');
  }

  lines.push('COMMIT;');
  lines.push('PRAGMA foreign_keys = ON;');
  return lines.join('\n');
}

