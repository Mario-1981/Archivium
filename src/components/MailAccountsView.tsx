import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Edit3,
  Eye,
  EyeOff,
  FileText,
  FolderOpen,
  KeyRound,
  Lock,
  Mail,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Trash2,
  Unlock,
  Upload,
  UserCheck,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type {
  AuthUser,
  DirectoryUser,
  EmailAccountRecord,
  EmailImportLogRecord,
  ImapFolderInfo,
  ImapSecurityMode,
  ImapTestResult,
  LockableMailField,
  MailAccountBulkImportResult,
  MailPollResult,
  MailPostAction,
  SecretVaultStatus,
  TagItem,
} from '../types';

interface MailAccountsViewProps {
  currentUser: AuthUser;
  users: DirectoryUser[];
  tags: TagItem[];
  canSelfConfigure: boolean;
  isMailAdmin: boolean;
  aiEnabled: boolean;
  onSelectDocument: (id: number) => void;
  onWorkspaceRefresh: () => void;
}

interface ProviderPreset {
  id: string;
  label: string;
  imap_host: string;
  imap_port: number;
  imap_security: ImapSecurityMode;
  hint: string;
}

const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'gmail',
    label: 'Gmail',
    imap_host: 'imap.gmail.com',
    imap_port: 993,
    imap_security: 'tls',
    hint: 'Bei Gmail mit 2FA bitte ein Google App-Passwort verwenden.',
  },
  {
    id: 'gmx',
    label: 'GMX',
    imap_host: 'imap.gmx.net',
    imap_port: 993,
    imap_security: 'tls',
    hint: 'IMAP muss in den GMX-Einstellungen unter „POP3/IMAP Abruf“ aktiviert sein.',
  },
  {
    id: 'webde',
    label: 'WEB.DE',
    imap_host: 'imap.web.de',
    imap_port: 993,
    imap_security: 'tls',
    hint: 'IMAP muss in den WEB.DE-Einstellungen aktiviert sein.',
  },
  {
    id: 'outlook',
    label: 'Outlook / M365',
    imap_host: 'outlook.office365.com',
    imap_port: 993,
    imap_security: 'tls',
    hint: 'IMAP-Zugriff und ggf. App-Passwort im Microsoft-Konto aktivieren.',
  },
  {
    id: 'ionos',
    label: 'IONOS',
    imap_host: 'imap.ionos.de',
    imap_port: 993,
    imap_security: 'tls',
    hint: 'Vollständige E-Mail-Adresse als IMAP-Benutzername verwenden.',
  },
  {
    id: 'strato',
    label: 'STRATO',
    imap_host: 'imap.strato.de',
    imap_port: 993,
    imap_security: 'tls',
    hint: 'Vollständige E-Mail-Adresse als IMAP-Benutzername verwenden.',
  },
  {
    id: 'mailbox',
    label: 'mailbox.org',
    imap_host: 'imap.mailbox.org',
    imap_port: 993,
    imap_security: 'tls',
    hint: 'Nutzt TLS auf Port 993 mit Ihrer mailbox.org-Adresse.',
  },
  {
    id: 'icloud',
    label: 'iCloud Mail',
    imap_host: 'imap.mail.me.com',
    imap_port: 993,
    imap_security: 'tls',
    hint: 'Erfordert ein anwendungsspezifisches Passwort aus appleid.apple.com.',
  },
  {
    id: 'custom',
    label: 'Eigener IMAP-Server',
    imap_host: '',
    imap_port: 993,
    imap_security: 'tls',
    hint: 'Für Dovecot, Mailcow, Posteo, Fastmail oder eigene Firmen-Mailserver.',
  },
];

const POLL_INTERVAL_OPTIONS = [
  { value: 0, label: 'Nur manuell' },
  { value: 5, label: 'Alle 5 Minuten' },
  { value: 15, label: 'Alle 15 Minuten' },
  { value: 30, label: 'Alle 30 Minuten' },
  { value: 60, label: 'Stündlich' },
  { value: 360, label: 'Alle 6 Stunden' },
];

const POST_ACTION_LABELS: Record<MailPostAction, string> = {
  mark_read: 'Als gelesen markieren',
  move_folder: 'In Ordner verschieben',
  none: 'Unverändert lassen',
  delete: 'Nach Import löschen',
};

const DEFAULT_EMAIL_PDF_KEYWORDS =
  'Rechnung, Invoice, Beleg, Quittung, Gutschrift, Zahlungsbeleg, Bestellbestätigung, Abrechnung, Mahnung, Zahlungserinnerung';

const DEFAULT_PARTIAL_LOCKED_FIELDS: LockableMailField[] = [
  'name',
  'imap_host',
  'imap_port',
  'imap_security',
  'folder',
  'post_action',
  'auto_poll_minutes',
];

type AdminLockMode = 'full' | 'partial' | 'none';

const IMAP_SPECIAL_USE_LABELS: Record<string, string> = {
  '\\Inbox': 'Posteingang',
  '\\Sent': 'Gesendet',
  '\\Drafts': 'Entwürfe',
  '\\Trash': 'Papierkorb',
  '\\Junk': 'Spam',
  '\\Archive': 'Archiv',
  '\\All': 'Alle Nachrichten',
  '\\Flagged': 'Markiert',
};

function parseFolderList(raw: string): string[] {
  const parts = String(raw || '').split(/[,;\r\n]+/);
  const result: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const normalized = trimmed.toUpperCase() === 'INBOX' ? 'INBOX' : trimmed;
    if (!seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }
  return result;
}

function serializeFolderList(folders: string[]): string {
  const cleaned = parseFolderList(folders.join(', '));
  return cleaned.length > 0 ? cleaned.join(', ') : 'INBOX';
}

interface AccountFormState {
  id: number | null;
  name: string;
  email_address: string;
  imap_host: string;
  imap_port: number;
  imap_security: ImapSecurityMode;
  imap_username: string;
  password: string;
  folder: string;
  only_unread: boolean;
  sender_filter: string;
  subject_filter: string;
  attachment_only: boolean;
  save_matching_email_as_pdf: boolean;
  email_pdf_senders: string;
  email_pdf_keywords: string;
  post_action: MailPostAction;
  move_to_folder: string;
  imap_tag: string;
  skip_imap_tags: string;
  auto_poll_minutes: number;
  run_ai_pipeline: boolean;
  default_tag_id: number | null;
  enabled: boolean;
  owner_id: number;
  lockMode: AdminLockMode;
  lockedFields: LockableMailField[];
}

interface ParsedBulkAccount {
  owner_username?: string;
  owner_id?: number;
  name: string;
  email_address?: string;
  imap_host?: string;
  imap_port?: number;
  imap_security?: ImapSecurityMode;
  imap_username?: string;
  password?: string;
  folder?: string;
  post_action?: MailPostAction;
  move_to_folder?: string;
  imap_tag?: string;
  skip_imap_tags?: string;
  auto_poll_minutes?: number;
  only_unread?: boolean;
  run_ai_pipeline?: boolean;
  enabled?: boolean;
}

const SAMPLE_CSV_IMPORT = `owner_username,name,email_address,imap_host,imap_port,imap_security,imap_username,password,folder,auto_poll_minutes,post_action
max,Firmenpostfach Max,max@firma.de,imap.firma.de,993,tls,max@firma.de,,INBOX,15,mark_read
anna,Rechnungen Anna,anna@firma.de,imap.firma.de,993,tls,,,INBOX,15,mark_read`;

const SAMPLE_JSON_IMPORT = JSON.stringify(
  [
    {
      owner_username: 'max',
      name: 'Firmenpostfach Max',
      email_address: 'max@firma.de',
      imap_host: 'imap.firma.de',
      imap_port: 993,
      imap_security: 'tls',
      imap_username: 'max@firma.de',
      folder: 'INBOX',
      auto_poll_minutes: 15,
      post_action: 'mark_read',
    },
  ],
  null,
  2
);

function parseCsvLine(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function parseBoolOptional(raw: unknown): boolean | undefined {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw !== 0;
  if (typeof raw === 'string') {
    const v = raw.trim().toLowerCase();
    if (!v) return undefined;
    if (v === 'true' || v === '1' || v === 'ja' || v === 'yes') return true;
    if (v === 'false' || v === '0' || v === 'nein' || v === 'no') return false;
  }
  return undefined;
}

function parseBulkMailboxInput(rawText: string): {
  accounts: ParsedBulkAccount[];
  error: string | null;
} {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { accounts: [], error: null };
  }

  // Try JSON first if it starts with [ or {
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.accounts)
          ? parsed.accounts
          : [parsed];
      const accounts: ParsedBulkAccount[] = [];
      for (const row of list) {
        if (!row || typeof row !== 'object') continue;
        const r = row as Record<string, unknown>;
        const name = String(r.name || r.bezeichnung || '').trim();
        if (!name) continue;
        const secRaw = String(r.imap_security || r.security || '').trim().toLowerCase();
        const postRaw = String(r.post_action || '').trim().toLowerCase();
        const item: ParsedBulkAccount = { name };
        if (r.owner_id !== undefined && String(r.owner_id).trim()) {
          const n = Number(r.owner_id);
          if (Number.isInteger(n) && n > 0) item.owner_id = n;
        }
        if (r.owner_username || r.username || r.besitzer) {
          item.owner_username = String(r.owner_username || r.username || r.besitzer).trim();
        }
        if (r.email_address || r.email) {
          item.email_address = String(r.email_address || r.email).trim();
        }
        if (r.imap_host || r.host) {
          item.imap_host = String(r.imap_host || r.host).trim();
        }
        if (r.imap_port !== undefined && String(r.imap_port).trim()) {
          const p = Number(r.imap_port);
          if (Number.isInteger(p) && p >= 1 && p <= 65535) item.imap_port = p;
        }
        if (secRaw === 'tls' || secRaw === 'starttls' || secRaw === 'none') {
          item.imap_security = secRaw;
        }
        if (r.imap_username) {
          item.imap_username = String(r.imap_username).trim();
        }
        if (r.password) {
          item.password = String(r.password);
        }
        if (r.folder) {
          item.folder = String(r.folder).trim();
        }
        if (
          postRaw === 'mark_read' ||
          postRaw === 'none' ||
          postRaw === 'move_folder' ||
          postRaw === 'delete'
        ) {
          item.post_action = postRaw;
        }
        if (r.move_to_folder) {
          item.move_to_folder = String(r.move_to_folder).trim();
        }
        if (r.imap_tag) {
          item.imap_tag = String(r.imap_tag).trim();
        }
        if (r.skip_imap_tags) {
          item.skip_imap_tags = String(r.skip_imap_tags).trim();
        }
        if (r.auto_poll_minutes !== undefined && String(r.auto_poll_minutes).trim()) {
          const m = Number(r.auto_poll_minutes);
          if (Number.isInteger(m) && m >= 0) item.auto_poll_minutes = m;
        }
        const onlyUnread = parseBoolOptional(r.only_unread);
        if (onlyUnread !== undefined) item.only_unread = onlyUnread;
        const runAi = parseBoolOptional(r.run_ai_pipeline);
        if (runAi !== undefined) item.run_ai_pipeline = runAi;
        const enabled = parseBoolOptional(r.enabled);
        if (enabled !== undefined) item.enabled = enabled;
        accounts.push(item);
      }
      if (accounts.length === 0) {
        return {
          accounts: [],
          error: 'JSON enthält keine gültigen Postfach-Einträge (Mindestfeld: „name“).',
        };
      }
      return { accounts, error: null };
    } catch {
      return { accounts: [], error: 'Ungültiges JSON-Format.' };
    }
  }

  // Otherwise parse as CSV (comma or semicolon separated)
  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));
  if (lines.length < 2) {
    return {
      accounts: [],
      error: 'CSV benötigt eine Kopfzeile (z. B. name,imap_host,...) und mindestens eine Datenzeile.',
    };
  }
  const delimiter = lines[0].includes(';') && !lines[0].includes(',') ? ';' : ',';
  const headers = parseCsvLine(lines[0], delimiter).map((h) => h.toLowerCase());
  if (!headers.includes('name') && !headers.includes('bezeichnung')) {
    return {
      accounts: [],
      error: 'CSV-Kopfzeile muss mindestens die Spalte „name“ enthalten.',
    };
  }

  const accounts: ParsedBulkAccount[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cols = parseCsvLine(lines[i], delimiter);
    const map: Record<string, string> = {};
    headers.forEach((h, idx) => {
      map[h] = cols[idx] ?? '';
    });
    const name = (map.name || map.bezeichnung || '').trim();
    if (!name) continue;
    const item: ParsedBulkAccount = { name };
    if (map.owner_id) {
      const n = Number(map.owner_id);
      if (Number.isInteger(n) && n > 0) item.owner_id = n;
    }
    if (map.owner_username || map.besitzer) {
      item.owner_username = (map.owner_username || map.besitzer).trim();
    }
    if (map.email_address || map.email) item.email_address = (map.email_address || map.email).trim();
    if (map.imap_host || map.host) item.imap_host = (map.imap_host || map.host).trim();
    if (map.imap_port || map.port) {
      const p = Number(map.imap_port || map.port);
      if (Number.isInteger(p) && p >= 1 && p <= 65535) item.imap_port = p;
    }
    const sec = (map.imap_security || map.security || '').toLowerCase();
    if (sec === 'tls' || sec === 'starttls' || sec === 'none') {
      item.imap_security = sec;
    }
    if (map.imap_username) item.imap_username = map.imap_username.trim();
    if (map.password) item.password = map.password;
    if (map.folder) item.folder = map.folder.trim();
    const post = (map.post_action || '').toLowerCase();
    if (post === 'mark_read' || post === 'none' || post === 'move_folder' || post === 'delete') {
      item.post_action = post;
    }
    if (map.move_to_folder) item.move_to_folder = map.move_to_folder.trim();
    if (map.imap_tag) item.imap_tag = map.imap_tag.trim();
    if (map.skip_imap_tags) item.skip_imap_tags = map.skip_imap_tags.trim();
    if (map.auto_poll_minutes) {
      const m = Number(map.auto_poll_minutes);
      if (Number.isInteger(m) && m >= 0) item.auto_poll_minutes = m;
    }
    const onlyUnread = parseBoolOptional(map.only_unread);
    if (onlyUnread !== undefined) item.only_unread = onlyUnread;
    const runAi = parseBoolOptional(map.run_ai_pipeline);
    if (runAi !== undefined) item.run_ai_pipeline = runAi;
    const enabled = parseBoolOptional(map.enabled);
    if (enabled !== undefined) item.enabled = enabled;
    accounts.push(item);
  }

  if (accounts.length === 0) {
    return { accounts: [], error: 'Keine gültigen Datenzeilen in der CSV gefunden.' };
  }
  return { accounts, error: null };
}

function formatDateTime(iso: string | null): string {
  if (!iso) return 'Noch nie';
  const normalized = iso.includes('T') ? iso : `${iso.replace(' ', 'T')}Z`;
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('de-DE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatPollInterval(minutes: number): string {
  if (!minutes || minutes <= 0) return 'Manuell';
  if (minutes < 60) return `Alle ${minutes} Min.`;
  if (minutes === 60) return 'Stündlich';
  return `Alle ${Math.round(minutes / 60)} Std.`;
}

function isFieldLockedOnAccount(account: EmailAccountRecord, field: LockableMailField): boolean {
  if (!account.managed_by_admin) return false;
  return account.locked_fields.includes('*') || account.locked_fields.includes(field);
}

export function MailAccountsView({
  currentUser,
  users,
  tags,
  canSelfConfigure,
  isMailAdmin,
  aiEnabled,
  onSelectDocument,
  onWorkspaceRefresh,
}: MailAccountsViewProps) {
  const [accounts, setAccounts] = useState<EmailAccountRecord[]>([]);
  const [logs, setLogs] = useState<EmailImportLogRecord[]>([]);
  const [secretVault, setSecretVault] = useState<SecretVaultStatus | null>(null);
  const [serverCanSelfConfig, setServerCanSelfConfig] = useState(canSelfConfigure);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [ownerFilter, setOwnerFilter] = useState<string>('all');
  const [pollingId, setPollingId] = useState<number | null>(null);
  const [pollingAll, setPollingAll] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  // Inline password prompt for accounts whose password is missing & editable
  const [quickPwAccountId, setQuickPwAccountId] = useState<number | null>(null);
  const [quickPwValue, setQuickPwValue] = useState('');

  // Create / Edit Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<EmailAccountRecord | null>(null);
  const [selectedPresetHint, setSelectedPresetHint] = useState<string | null>(null);
  const [form, setForm] = useState<AccountFormState>(() =>
    createEmptyForm(currentUser, aiEnabled, isMailAdmin)
  );
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Live IMAP test & folder discovery inside modal
  const [testing, setTesting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [testResult, setTestResult] = useState<ImapTestResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [discoveredFolders, setDiscoveredFolders] = useState<ImapFolderInfo[]>([]);
  const [folderSearch, setFolderSearch] = useState('');
  const [manualFolderDraft, setManualFolderDraft] = useState('');

  // Admin Bulk Import Modal state
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importRawText, setImportRawText] = useState('');
  const [importDefaultOwnerId, setImportDefaultOwnerId] = useState<string>('');
  const [importLockMode, setImportLockMode] = useState<'full' | 'configured'>('full');
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<MailAccountBulkImportResult | null>(null);

  const activeUsers = useMemo(() => users.filter((u) => Boolean(u.is_active)), [users]);
  const effectiveCanSelfConfigure = canSelfConfigure || serverCanSelfConfig;

  useEffect(() => {
    if (!importDefaultOwnerId && activeUsers.length > 0) {
      setImportDefaultOwnerId(String(activeUsers[0].id));
    }
  }, [importDefaultOwnerId, activeUsers]);

  function createEmptyForm(
    user: AuthUser,
    aiOn: boolean,
    adminMode: boolean,
    preset?: ProviderPreset
  ): AccountFormState {
    return {
      id: null,
      name: preset && preset.id !== 'custom' ? `${preset.label} Postfach` : '',
      email_address: adminMode ? '' : user.email || '',
      imap_host: preset?.imap_host || '',
      imap_port: preset?.imap_port || 993,
      imap_security: preset?.imap_security || 'tls',
      imap_username: adminMode ? '' : user.email || '',
      password: '',
      folder: 'INBOX',
      only_unread: true,
      sender_filter: '',
      subject_filter: '',
      attachment_only: true,
      save_matching_email_as_pdf: false,
      email_pdf_senders: '',
      email_pdf_keywords: '',
      post_action: 'mark_read',
      move_to_folder: 'Archivium',
      imap_tag: '',
      skip_imap_tags: '',
      auto_poll_minutes: 15,
      run_ai_pipeline: aiOn,
      default_tag_id: null,
      enabled: true,
      owner_id: user.id,
      lockMode: adminMode ? 'full' : 'none',
      lockedFields: [...DEFAULT_PARTIAL_LOCKED_FIELDS],
    };
  }

  const loadMailData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<{
        accounts: EmailAccountRecord[];
        logs: EmailImportLogRecord[];
        secretVault?: SecretVaultStatus;
        canSelfConfigure?: boolean;
      }>('/api/v1/mail-accounts');
      setAccounts(data.accounts);
      setLogs(data.logs);
      if (data.secretVault) {
        setSecretVault(data.secretVault);
      }
      if (typeof data.canSelfConfigure === 'boolean') {
        setServerCanSelfConfig(data.canSelfConfigure);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'E-Mail-Postfächer konnten nicht geladen werden.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMailData();
  }, [loadMailData]);

  useEffect(() => {
    const onPullRefresh = () => {
      void loadMailData();
    };
    window.addEventListener('archivium:pull-refresh', onPullRefresh);
    return () => window.removeEventListener('archivium:pull-refresh', onPullRefresh);
  }, [loadMailData]);

  function openCreateModal(preset?: ProviderPreset) {
    const nextForm = createEmptyForm(currentUser, aiEnabled, isMailAdmin, preset);
    setEditingAccount(null);
    setForm(nextForm);
    setSelectedPresetHint(preset?.hint || null);
    setFormError(null);
    setShowPassword(false);
    setTestResult(null);
    setTestError(null);
    setDiscoveredFolders([]);
    setFolderSearch('');
    setManualFolderDraft('');
    setModalOpen(true);
  }

  function openEditModal(account: EmailAccountRecord) {
    const lockMode: AdminLockMode = !account.managed_by_admin
      ? 'none'
      : account.is_fully_locked
        ? 'full'
        : 'partial';
    const lockedFields = account.locked_fields.filter(
      (f): f is LockableMailField => f !== '*'
    );

    setEditingAccount(account);
    setForm({
      id: account.id,
      name: account.name,
      email_address: account.email_address,
      imap_host: account.imap_host,
      imap_port: account.imap_port,
      imap_security: account.imap_security,
      imap_username: account.imap_username,
      password: '',
      folder: account.folder,
      only_unread: account.only_unread,
      sender_filter: account.sender_filter,
      subject_filter: account.subject_filter,
      attachment_only: true,
      save_matching_email_as_pdf: account.save_matching_email_as_pdf ?? false,
      email_pdf_senders: account.email_pdf_senders || '',
      email_pdf_keywords: account.email_pdf_keywords || '',
      post_action: account.post_action,
      move_to_folder: account.move_to_folder,
      imap_tag: account.imap_tag || '',
      skip_imap_tags: account.skip_imap_tags || '',
      auto_poll_minutes: account.auto_poll_minutes,
      run_ai_pipeline: account.run_ai_pipeline,
      default_tag_id: account.default_tag_id,
      enabled: account.enabled,
      owner_id: account.owner_id,
      lockMode,
      lockedFields: lockedFields.length > 0 ? lockedFields : [...DEFAULT_PARTIAL_LOCKED_FIELDS],
    });
    setSelectedPresetHint(null);
    setFormError(null);
    setShowPassword(false);
    setTestResult(null);
    setTestError(null);
    setDiscoveredFolders([]);
    setFolderSearch('');
    setManualFolderDraft('');
    setModalOpen(true);
  }

  function applyPreset(preset: ProviderPreset) {
    setForm((prev) => ({
      ...prev,
      name: prev.name || (preset.id !== 'custom' ? `${preset.label} Postfach` : ''),
      imap_host: preset.imap_host || prev.imap_host,
      imap_port: preset.imap_port,
      imap_security: preset.imap_security,
    }));
    setSelectedPresetHint(preset.hint);
  }

  function toggleAdminFieldLock(field: LockableMailField) {
    setForm((prev) => {
      const exists = prev.lockedFields.includes(field);
      return {
        ...prev,
        lockMode: 'partial',
        lockedFields: exists
          ? prev.lockedFields.filter((f) => f !== field)
          : [...prev.lockedFields, field],
      };
    });
  }

  function lockConfiguredFieldsAutomatically() {
    const nextLocked: LockableMailField[] = [];
    if (form.name.trim()) nextLocked.push('name');
    if (form.email_address.trim()) nextLocked.push('email_address');
    if (form.imap_host.trim()) {
      nextLocked.push('imap_host', 'imap_port', 'imap_security');
    }
    if (form.imap_username.trim()) nextLocked.push('imap_username');
    if (form.password.length > 0 || editingAccount?.has_password) nextLocked.push('password');
    if (form.folder.trim()) nextLocked.push('folder');
    if (form.sender_filter.trim()) nextLocked.push('sender_filter');
    if (form.subject_filter.trim()) nextLocked.push('subject_filter');
    if (form.email_pdf_senders.trim()) nextLocked.push('email_pdf_senders');
    if (form.email_pdf_keywords.trim()) nextLocked.push('email_pdf_keywords');
    if (form.post_action === 'move_folder' && form.move_to_folder.trim()) {
      nextLocked.push('post_action', 'move_to_folder');
    } else {
      nextLocked.push('post_action');
    }
    if (form.imap_tag.trim()) nextLocked.push('imap_tag');
    if (form.skip_imap_tags.trim()) nextLocked.push('skip_imap_tags');
    nextLocked.push('auto_poll_minutes');
    if (form.default_tag_id) nextLocked.push('default_tag_id');
    setForm((prev) => ({
      ...prev,
      lockMode: 'partial',
      lockedFields: nextLocked,
    }));
  }

  // Whether a field is read-only for the CURRENT editor inside the modal
  function isFieldDisabledForViewer(field: LockableMailField): boolean {
    if (isMailAdmin) return false;
    if (!editingAccount) return false;
    return isFieldLockedOnAccount(editingAccount, field);
  }

  function renderFieldLabel(label: string, field: LockableMailField, required = false) {
    const disabledForUser = isFieldDisabledForViewer(field);
    const adminPartialMode = isMailAdmin && form.lockMode === 'partial';
    const isAdminLocked = form.lockedFields.includes(field);

    return (
      <div className="flex items-center justify-between gap-2 mb-1">
        <label className="font-medium text-slate-700 dark:text-slate-300">
          {label}
          {required ? ' *' : ''}
        </label>
        {disabledForUser && (
          <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400 shrink-0">
            <Lock className="w-3 h-3" />
            Gesperrt
          </span>
        )}
        {adminPartialMode && (
          <button
            type="button"
            onClick={() => toggleAdminFieldLock(field)}
            className={`inline-flex items-center gap-1 text-[11px] font-medium transition-colors cursor-pointer shrink-0 ${
              isAdminLocked
                ? 'text-amber-700 dark:text-amber-400 hover:text-amber-900 dark:hover:text-amber-300'
                : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
            }`}
            title={
              isAdminLocked
                ? 'Feld ist für den Benutzer gesperrt (klicken zum Freigeben)'
                : 'Feld ist für den Benutzer bearbeitbar (klicken zum Sperren)'
            }
          >
            {isAdminLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
            {isAdminLocked ? 'Gesperrt' : 'Frei'}
          </button>
        )}
      </div>
    );
  }

  function renderCheckboxLockToggle(field: LockableMailField) {
    const disabledForUser = isFieldDisabledForViewer(field);
    const adminPartialMode = isMailAdmin && form.lockMode === 'partial';
    const isAdminLocked = form.lockedFields.includes(field);

    if (disabledForUser) {
      return (
        <span className="inline-flex items-center gap-1 text-[10px] text-amber-700 dark:text-amber-400 ml-1.5">
          <Lock className="w-2.5 h-2.5" />
          Gesperrt
        </span>
      );
    }
    if (!adminPartialMode) return null;
    return (
      <button
        type="button"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          toggleAdminFieldLock(field);
        }}
        className={`inline-flex items-center gap-1 text-[10px] font-medium ml-2 cursor-pointer ${
          isAdminLocked
            ? 'text-amber-700 dark:text-amber-400'
            : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
        }`}
      >
        {isAdminLocked ? <Lock className="w-2.5 h-2.5" /> : <Unlock className="w-2.5 h-2.5" />}
        {isAdminLocked ? 'Gesperrt' : 'Frei'}
      </button>
    );
  }

  const selectedMonitoredFolders = useMemo(() => {
    const parsed = parseFolderList(form.folder);
    return parsed.length > 0 ? parsed : ['INBOX'];
  }, [form.folder]);

  function toggleMonitoredFolder(folderPath: string) {
    const normalized = folderPath.trim().toUpperCase() === 'INBOX' ? 'INBOX' : folderPath.trim();
    if (!normalized) return;
    setForm((prev) => {
      const current = parseFolderList(prev.folder);
      const exists = current.includes(normalized);
      let next: string[];
      if (exists) {
        if (current.length <= 1) return prev;
        next = current.filter((f) => f !== normalized);
      } else {
        next = [...current, normalized];
      }
      return { ...prev, folder: serializeFolderList(next) };
    });
  }

  function addManualFolders() {
    const incoming = parseFolderList(manualFolderDraft);
    if (incoming.length === 0) return;
    setForm((prev) => {
      const merged = parseFolderList(`${prev.folder}, ${incoming.join(', ')}`);
      return { ...prev, folder: serializeFolderList(merged) };
    });
    setManualFolderDraft('');
  }

  function removeMonitoredFolder(folderPath: string) {
    setForm((prev) => {
      const current = parseFolderList(prev.folder);
      if (current.length <= 1) return prev;
      const next = current.filter((f) => f !== folderPath);
      return { ...prev, folder: serializeFolderList(next) };
    });
  }

  async function handleTestConnection() {
    setTesting(true);
    setFormError(null);
    setTestError(null);
    setTestResult(null);
    try {
      const effectiveFolderString = manualFolderDraft.trim()
        ? serializeFolderList([...selectedMonitoredFolders, ...parseFolderList(manualFolderDraft)])
        : serializeFolderList(selectedMonitoredFolders);

      const res = await apiRequest<ImapTestResult>('/api/v1/mail-accounts/test', {
        method: 'POST',
        body: JSON.stringify({
          account_id: form.id || undefined,
          imap_host: form.imap_host.trim(),
          imap_port: Number(form.imap_port) || 993,
          imap_security: form.imap_security,
          imap_username: form.imap_username.trim(),
          password: form.password || undefined,
          folder: effectiveFolderString,
        }),
      });
      setTestResult(res);
      setDiscoveredFolders(res.folders);
      setFolderSearch('');
    } catch (err) {
      setTestError(err instanceof Error ? err.message : 'Verbindungstest fehlgeschlagen.');
    } finally {
      setTesting(false);
    }
  }

  async function handleSaveAccount(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    try {
      const managedByAdminPayload = isMailAdmin ? form.lockMode !== 'none' : undefined;
      const lockedFieldsPayload = isMailAdmin
        ? form.lockMode === 'full'
          ? ['*']
          : form.lockMode === 'partial'
            ? form.lockedFields
            : []
        : undefined;

      const finalFolderString = manualFolderDraft.trim()
        ? serializeFolderList([...selectedMonitoredFolders, ...parseFolderList(manualFolderDraft)])
        : serializeFolderList(selectedMonitoredFolders);

      const payload: Record<string, unknown> = {
        name: form.name,
        email_address: form.email_address,
        imap_host: form.imap_host,
        imap_port: Number(form.imap_port),
        imap_security: form.imap_security,
        imap_username: form.imap_username,
        password: form.password.length > 0 ? form.password : undefined,
        folder: finalFolderString,
        only_unread: form.only_unread,
        sender_filter: form.sender_filter,
        subject_filter: form.subject_filter,
        attachment_only: true,
        save_matching_email_as_pdf: form.save_matching_email_as_pdf,
        email_pdf_senders: form.email_pdf_senders,
        email_pdf_keywords: form.email_pdf_keywords,
        post_action: form.post_action,
        move_to_folder: form.move_to_folder,
        imap_tag: form.imap_tag,
        skip_imap_tags: form.skip_imap_tags,
        auto_poll_minutes: Number(form.auto_poll_minutes),
        run_ai_pipeline: form.run_ai_pipeline,
        default_tag_id: form.default_tag_id,
        enabled: form.enabled,
        owner_id: isMailAdmin ? form.owner_id : currentUser.id,
      };
      if (isMailAdmin) {
        payload.managed_by_admin = managedByAdminPayload;
        payload.locked_fields = lockedFieldsPayload;
      }

      if (form.id) {
        await apiRequest(`/api/v1/mail-accounts/${form.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setBanner({ type: 'success', text: `Postfach „${form.name}“ wurde aktualisiert.` });
      } else {
        await apiRequest('/api/v1/mail-accounts', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setBanner({
          type: 'success',
          text:
            isMailAdmin && form.lockMode === 'partial'
              ? `Teil-vorkonfiguriertes Postfach „${form.name}“ wurde angelegt. Gesperrte Felder sind geschützt; der Benutzer kann die offenen Felder selbst ergänzen.`
              : `Postfach „${form.name}“ wurde eingerichtet.`,
        });
      }

      setModalOpen(false);
      await loadMailData();
      onWorkspaceRefresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Postfach konnte nicht gespeichert werden.');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleEnabled(account: EmailAccountRecord) {
    setBanner(null);
    try {
      const payload: Record<string, unknown> = {
        name: account.name,
        email_address: account.email_address,
        imap_host: account.imap_host,
        imap_port: account.imap_port,
        imap_security: account.imap_security,
        imap_username: account.imap_username,
        folder: account.folder,
        only_unread: account.only_unread,
        sender_filter: account.sender_filter,
        subject_filter: account.subject_filter,
        attachment_only: true,
        save_matching_email_as_pdf: account.save_matching_email_as_pdf,
        email_pdf_senders: account.email_pdf_senders || '',
        email_pdf_keywords: account.email_pdf_keywords || '',
        post_action: account.post_action,
        move_to_folder: account.move_to_folder,
        imap_tag: account.imap_tag || '',
        skip_imap_tags: account.skip_imap_tags || '',
        auto_poll_minutes: account.auto_poll_minutes,
        run_ai_pipeline: account.run_ai_pipeline,
        default_tag_id: account.default_tag_id,
        enabled: !account.enabled,
        owner_id: account.owner_id,
      };
      if (isMailAdmin) {
        payload.managed_by_admin = account.managed_by_admin;
        payload.locked_fields = account.locked_fields;
      }
      await apiRequest(`/api/v1/mail-accounts/${account.id}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      await loadMailData();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Status konnte nicht geändert werden.',
      });
    }
  }

  async function handleDeleteAccount(id: number) {
    setBanner(null);
    try {
      await apiRequest(`/api/v1/mail-accounts/${id}`, { method: 'DELETE' });
      setConfirmDeleteId(null);
      setBanner({ type: 'success', text: 'E-Mail-Postfach wurde entfernt.' });
      await loadMailData();
      onWorkspaceRefresh();
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Postfach konnte nicht gelöscht werden.',
      });
    }
  }

  async function handlePollSingle(account: EmailAccountRecord, overridePassword?: string) {
    if (!account.is_complete && !overridePassword) {
      if (account.can_edit) {
        openEditModal(account);
        return;
      }
      setBanner({
        type: 'error',
        text: 'Dieses Postfach ist noch nicht vollständig konfiguriert. Bitte wenden Sie sich an einen Administrator.',
      });
      return;
    }

    const passwordLockedForViewer = !isMailAdmin && isFieldLockedOnAccount(account, 'password');
    if (!account.has_password && !overridePassword) {
      if (passwordLockedForViewer) {
        setBanner({
          type: 'error',
          text: 'Das IMAP-Passwort dieses Postfachs wird vom Administrator verwaltet und ist noch nicht hinterlegt.',
        });
        return;
      }
      setQuickPwAccountId(account.id);
      setQuickPwValue('');
      return;
    }

    setPollingId(account.id);
    setBanner(null);
    try {
      const data = await apiRequest<{ result: MailPollResult }>(
        `/api/v1/mail-accounts/${account.id}/poll`,
        {
          method: 'POST',
          body: JSON.stringify(overridePassword ? { password: overridePassword } : {}),
        }
      );
      setQuickPwAccountId(null);
      setQuickPwValue('');
      setBanner({
        type: 'success',
        text: `${account.name}: ${data.result.message}`,
      });
      await loadMailData();
      if (data.result.importedDocuments > 0) {
        onWorkspaceRefresh();
      }
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'E-Mail-Abruf fehlgeschlagen.',
      });
      await loadMailData();
    } finally {
      setPollingId(null);
    }
  }

  async function handlePollAll() {
    setPollingAll(true);
    setBanner(null);
    try {
      const data = await apiRequest<{
        results: Array<{
          accountId: number;
          accountName: string;
          ok: boolean;
          importedDocuments: number;
          message: string;
        }>;
      }>('/api/v1/mail-accounts/poll-all', { method: 'POST' });

      const totalImported = data.results.reduce((sum, r) => sum + r.importedDocuments, 0);
      const failures = data.results.filter((r) => !r.ok);
      if (data.results.length === 0) {
        setBanner({
          type: 'error',
          text: 'Keine aktiven, vollständig eingerichteten eigenen Postfächer zum Abrufen gefunden.',
        });
      } else if (failures.length > 0) {
        setBanner({
          type: 'error',
          text: `${totalImported} Dokument(e) importiert · ${failures.length} Fehler (${failures[0].accountName}: ${failures[0].message})`,
        });
      } else {
        setBanner({
          type: 'success',
          text: `${data.results.length} Postfach/Postfächer geprüft · ${totalImported} neue Dokument(e) importiert.`,
        });
      }

      await loadMailData();
      if (totalImported > 0) {
        onWorkspaceRefresh();
      }
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Gesamtabruf fehlgeschlagen.',
      });
    } finally {
      setPollingAll(false);
    }
  }

  const parsedBulk = useMemo(() => parseBulkMailboxInput(importRawText), [importRawText]);

  async function handleBulkImportSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!isMailAdmin) return;
    setImportError(null);
    setImportResult(null);

    if (parsedBulk.error) {
      setImportError(parsedBulk.error);
      return;
    }
    if (parsedBulk.accounts.length === 0) {
      setImportError('Bitte geben Sie mindestens ein Postfach als CSV oder JSON ein.');
      return;
    }

    setImporting(true);
    try {
      const res = await apiRequest<MailAccountBulkImportResult>('/api/v1/mail-accounts/import', {
        method: 'POST',
        body: JSON.stringify({
          accounts: parsedBulk.accounts,
          defaultOwnerId: importDefaultOwnerId ? Number(importDefaultOwnerId) : undefined,
          lockMode: importLockMode,
        }),
      });
      setImportResult(res);
      if (res.importedCount > 0) {
        setBanner({
          type: 'success',
          text: `${res.importedCount} E-Mail-Postfach/Postfächer erfolgreich importiert und Benutzern zugeordnet.`,
        });
        await loadMailData();
        onWorkspaceRefresh();
      }
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Postfach-Import fehlgeschlagen.');
    } finally {
      setImporting(false);
    }
  }

  function handleImportFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setImportRawText(reader.result);
        setImportError(null);
        setImportResult(null);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  const ownEnabledCompleteAccounts = accounts.filter(
    (a) => a.owner_id === currentUser.id && a.enabled && a.is_complete
  );

  const distinctOwners = useMemo(() => {
    const map = new Map<number, { id: number; name: string; username: string; count: number }>();
    for (const acc of accounts) {
      const cur = map.get(acc.owner_id);
      if (cur) {
        cur.count += 1;
      } else {
        map.set(acc.owner_id, {
          id: acc.owner_id,
          name: acc.owner_name,
          username: acc.owner_username,
          count: 1,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name, 'de'));
  }, [accounts]);

  const visibleAccounts = useMemo(() => {
    if (!isMailAdmin || ownerFilter === 'all') return accounts;
    const targetId = Number(ownerFilter);
    return accounts.filter((a) => a.owner_id === targetId);
  }, [accounts, isMailAdmin, ownerFilter]);

  // Required flags inside modal: Admin in partial mode can leave unlocked connection fields empty
  const isAdminPartialMode = isMailAdmin && form.lockMode === 'partial';
  const hostRequired = !isAdminPartialMode || form.lockedFields.includes('imap_host');
  const usernameRequired = !isAdminPartialMode || form.lockedFields.includes('imap_username');
  const passwordRequired =
    !form.id && !isAdminPartialMode && !isFieldDisabledForViewer('password');

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            E-Mail-Postfächer (IMAP-Dokumentenabruf)
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            {isMailAdmin
              ? 'Verwalten, importieren und (teil-)vorkonfigurieren Sie IMAP-Postfächer für beliebige Benutzer.'
              : 'Rufen Sie Rechnungen, PDFs und Belege automatisch aus Ihren zugeordneten IMAP-Postfächern ab.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {ownEnabledCompleteAccounts.length > 0 && (
            <button
              type="button"
              onClick={() => void handlePollAll()}
              disabled={pollingAll}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${pollingAll ? 'animate-spin' : ''}`} />
              Alle abrufen
            </button>
          )}
          {isMailAdmin && (
            <button
              type="button"
              onClick={() => {
                setImportError(null);
                setImportResult(null);
                setImportModalOpen(true);
              }}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              Postfächer importieren
            </button>
          )}
          {(effectiveCanSelfConfigure || isMailAdmin) && (
            <button
              type="button"
              onClick={() => openCreateModal()}
              className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors flex items-center gap-2 whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              {isMailAdmin ? 'Postfach einrichten' : 'Postfach verbinden'}
            </button>
          )}
        </div>
      </div>

      {/* Assignment, Permissions & Security Info Strip */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <UserCheck className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0 mt-0.5" />
          <div className="text-xs text-slate-600 dark:text-slate-300 space-y-0.5">
            <p className="font-medium text-slate-900 dark:text-slate-100">
              Automatische Benutzer-Zuordnung &amp; Zugriffsregeln
            </p>
            <p>
              {isMailAdmin ? (
                <>
                  Als Administrator können Sie Postfächer vollständig sperren (vom Benutzer nicht
                  änderbar) oder teil-vorkonfigurieren — offene Felder darf der zugewiesene
                  Benutzer unabhängig vom Gruppenrecht selbst ausfüllen.
                </>
              ) : effectiveCanSelfConfigure ? (
                <>
                  Abgerufene Dokumente werden automatisch{' '}
                  <span className="font-mono text-slate-900 dark:text-slate-100">
                    @{currentUser.username}
                  </span>{' '}
                  zugeordnet. Vom Administrator festgelegte Postfächer oder gesperrte Felder sind
                  schreibgeschützt.
                </>
              ) : (
                <>
                  Ihre Benutzergruppe darf keine eigenen Postfächer neu anlegen. Zugewiesene
                  Postfächer können Sie abrufen; bei teil-vorkonfigurierten Postfächern dürfen Sie
                  die freigegebenen Felder unabhängig vom Gruppenrecht ergänzen.
                </>
              )}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
          <ShieldCheck className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
          <span>
            {secretVault && !secretVault.keyPersistent
              ? 'AES-256-GCM aktiv (für Neustarts SECRETS_ENCRYPTION_KEY setzen)'
              : 'IMAP-Passwörter AES-256-GCM verschlüsselt in DB'}
          </span>
        </div>
      </div>

      {/* Admin Owner Filter Bar */}
      {isMailAdmin && distinctOwners.length > 1 && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate-500 dark:text-slate-400 font-medium">Filter nach Besitzer:</span>
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
            <button
              type="button"
              onClick={() => setOwnerFilter('all')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                ownerFilter === 'all'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Alle ({accounts.length})
            </button>
            {distinctOwners.map((o) => (
              <button
                key={o.id}
                type="button"
                onClick={() => setOwnerFilter(String(o.id))}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  ownerFilter === String(o.id)
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {o.name} ({o.count})
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Status Banner */}
      {banner && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs flex items-center justify-between gap-3 ${
            banner.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
              : 'bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-900 text-red-800 dark:text-red-300'
          }`}
        >
          <span className="flex items-center gap-2">
            {banner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            {banner.text}
          </span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="opacity-70 hover:opacity-100 cursor-pointer"
            aria-label="Hinweis schließen"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-4 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {/* Accounts List or Onboarding Empty State */}
      {loading ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center text-sm text-slate-500">
          E-Mail-Postfächer werden geladen…
        </div>
      ) : visibleAccounts.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
          <div className="max-w-xl">
            <div className="flex items-center gap-2.5 text-slate-900 dark:text-slate-100 font-semibold text-sm">
              <Mail className="w-4 h-4 text-teal-700 dark:text-teal-400" />
              Noch kein E-Mail-Postfach verbunden
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 leading-relaxed">
              {effectiveCanSelfConfigure || isMailAdmin
                ? 'Wählen Sie einen E-Mail-Anbieter aus, um die IMAP-Verbindungsdaten direkt vorzubefüllen. Anhänge (PDF, Bilder, Textdateien) werden automatisch abgerufen und dem gewählten Konto zugeordnet.'
                : 'Derzeit wurde Ihrem Konto noch kein E-Mail-Postfach durch einen Administrator zugewiesen.'}
            </p>
          </div>

          {effectiveCanSelfConfigure || isMailAdmin ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
              {PROVIDER_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => openCreateModal(preset)}
                  className="text-left p-3 rounded-lg border border-slate-200 dark:border-slate-800 hover:border-teal-600 dark:hover:border-teal-500 hover:bg-teal-50/40 dark:hover:bg-teal-950/20 transition-colors cursor-pointer"
                >
                  <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    {preset.label}
                  </p>
                  <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate mt-0.5">
                    {preset.imap_host || 'Manuell konfigurieren'}
                  </p>
                </button>
              ))}
            </div>
          ) : (
            <p className="text-xs text-amber-700 dark:text-amber-400">
              Ihre Benutzergruppe hat keine Berechtigung zur eigenständigen Einrichtung von
              E-Mail-Postfächern. Bitte wenden Sie sich an einen Administrator.
            </p>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          {visibleAccounts.map((acc) => {
            const isPolling = pollingId === acc.id;
            const statusColor =
              acc.last_poll_status === 'ok'
                ? 'text-emerald-700 dark:text-emerald-400'
                : acc.last_poll_status === 'error'
                  ? 'text-red-700 dark:text-red-400'
                  : 'text-slate-500 dark:text-slate-400';

            const canToggleEnabled =
              isMailAdmin || (acc.can_edit && !isFieldLockedOnAccount(acc, 'enabled'));
            const passwordLockedForViewer =
              !isMailAdmin && isFieldLockedOnAccount(acc, 'password');

            return (
              <div
                key={acc.id}
                className={`bg-white dark:bg-slate-900 border rounded-xl p-5 flex flex-col justify-between gap-4 ${
                  acc.enabled
                    ? 'border-slate-200 dark:border-slate-800'
                    : 'border-slate-200/70 dark:border-slate-800/60 opacity-75'
                }`}
              >
                <div className="space-y-3">
                  {/* Top Row */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {acc.name}
                        </h3>
                        {!acc.enabled && (
                          <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                            · Pausiert
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                        {acc.email_address || acc.imap_username || 'Noch keine E-Mail-Adresse hinterlegt'}
                      </p>
                      {/* Clean unboxed governance line */}
                      {acc.managed_by_admin && (
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-1 text-[11px]">
                          {acc.is_fully_locked ? (
                            <span className="inline-flex items-center gap-1 font-medium text-amber-700 dark:text-amber-400">
                              <Lock className="w-3 h-3 shrink-0" />
                              Vom Admin eingerichtet (nicht änderbar)
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 font-medium text-teal-700 dark:text-teal-400">
                              <SlidersHorizontal className="w-3 h-3 shrink-0" />
                              Teil-vorkonfiguriert ({acc.locked_fields.length}{' '}
                              {acc.locked_fields.length === 1 ? 'Feld' : 'Felder'} gesperrt)
                            </span>
                          )}
                          {!acc.is_complete && (
                            <span className="text-amber-700 dark:text-amber-400 font-medium">
                              · Zugangsdaten unvollständig
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="text-right shrink-0">
                      <p className="font-mono text-sm font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                        {acc.total_imported_docs}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">Dokumente</p>
                      {typeof acc.processed_messages_count === 'number' &&
                        acc.processed_messages_count > 0 && (
                          <p className="text-[10px] font-mono text-slate-400 tabular-nums mt-0.5">
                            {acc.processed_messages_count} Mails gemerkt
                          </p>
                        )}
                    </div>
                  </div>

                  {/* Metadata Grid */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800/80 rounded-lg p-3">
                    <div className="flex items-center gap-2 min-w-0">
                      <Server className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span className="font-mono text-[11px] truncate">
                        {acc.imap_host
                          ? `${acc.imap_host}:${acc.imap_port} (${acc.imap_security.toUpperCase()})`
                          : 'IMAP-Server noch offen'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 min-w-0">
                      <FolderOpen className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      {(() => {
                        const accFolders = acc.folders?.length
                          ? acc.folders
                          : parseFolderList(acc.folder);
                        return (
                          <span className="truncate" title={accFolders.join(', ')}>
                            Ordner
                            {accFolders.length > 1 ? ` (${accFolders.length})` : ''}:{' '}
                            <span className="font-mono text-[11px]">{accFolders.join(', ')}</span>
                          </span>
                        );
                      })()}
                    </div>
                    <div className="flex items-center gap-2 min-w-0">
                      <UserCheck className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400 shrink-0" />
                      <span className="truncate">
                        Eigentümer:{' '}
                        <span className="font-medium text-slate-900 dark:text-slate-100">
                          {acc.owner_name}
                        </span>{' '}
                        <span className="font-mono text-[11px] text-slate-500">
                          (@{acc.owner_username})
                        </span>
                      </span>
                    </div>
                    <div className="flex items-center gap-2 min-w-0">
                      <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span className="truncate">
                        Intervall: {formatPollInterval(acc.auto_poll_minutes)}
                      </span>
                    </div>
                  </div>

                  {/* Rules & Password Status Line */}
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                    <span>
                      Modus: {acc.only_unread ? 'Nur ungelesen' : 'Alle E-Mails'} ·{' '}
                      {acc.save_matching_email_as_pdf &&
                      (acc.email_pdf_senders || '').trim() &&
                      (acc.email_pdf_keywords || '').trim()
                        ? 'Nur Anhänge (+ Ausnahme-Mails als PDF)'
                        : 'Nur Anhänge'}
                    </span>
                    <span>
                      Danach: {POST_ACTION_LABELS[acc.post_action]}
                      {acc.post_action === 'move_folder' && acc.move_to_folder
                        ? ` (${acc.move_to_folder})`
                        : ''}
                    </span>
                    {acc.default_tag_name && (
                      <span className="inline-flex items-center gap-1 text-slate-700 dark:text-slate-300">
                        <Tag className="w-3 h-3" />
                        {acc.default_tag_name}
                      </span>
                    )}
                    {acc.run_ai_pipeline && aiEnabled && (
                      <span className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-400">
                        <Sparkles className="w-3 h-3" />
                        KI aktiv
                      </span>
                    )}
                    <span
                      className={`inline-flex items-center gap-1 ${
                        acc.password_decryption_unavailable
                          ? 'text-amber-700 dark:text-amber-400 font-medium'
                          : acc.has_password
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-amber-700 dark:text-amber-400 font-medium'
                      }`}
                    >
                      <KeyRound className="w-3 h-3" />
                      {acc.password_decryption_unavailable
                        ? 'Passwort nicht entschlüsselbar'
                        : acc.has_password
                          ? acc.password_from_env
                            ? 'Passwort via ENV'
                            : acc.password_stored_in_db
                              ? 'Verschlüsselt in DB'
                              : 'Passwort aktiv'
                          : passwordLockedForViewer
                            ? 'Passwort durch Admin ausstehend'
                            : 'Passwort fehlt'}
                    </span>
                  </div>

                  {/* Filters Summary */}
                  {(acc.sender_filter ||
                    acc.subject_filter ||
                    acc.imap_tag ||
                    acc.skip_imap_tags ||
                    (acc.save_matching_email_as_pdf &&
                      Boolean((acc.email_pdf_senders || '').trim() || (acc.email_pdf_keywords || '').trim()))) && (
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 space-y-0.5">
                      {acc.imap_tag && (
                        <p className="truncate">
                          IMAP-Tag nach Import:{' '}
                          <span className="font-mono text-teal-700 dark:text-teal-400">
                            {acc.imap_tag}
                          </span>
                        </p>
                      )}
                      {acc.skip_imap_tags && (
                        <p className="truncate">
                          IMAP-Tags überspringen:{' '}
                          <span className="font-mono">{acc.skip_imap_tags}</span>
                        </p>
                      )}
                      {acc.sender_filter && (
                        <p className="truncate">
                          Absender-Filter: <span className="font-mono">{acc.sender_filter}</span>
                        </p>
                      )}
                      {acc.subject_filter && (
                        <p className="truncate">
                          Betreff-Filter: <span className="font-mono">{acc.subject_filter}</span>
                        </p>
                      )}
                      {acc.save_matching_email_as_pdf && (acc.email_pdf_senders || '').trim() && (
                        <p className="truncate">
                          Ohne Anhang – Erlaubte Absender:{' '}
                          <span className="font-mono">{acc.email_pdf_senders}</span>
                        </p>
                      )}
                      {acc.save_matching_email_as_pdf && (acc.email_pdf_keywords || '').trim() && (
                        <p className="truncate">
                          Ohne Anhang – Schlagwörter:{' '}
                          <span className="font-mono">{acc.email_pdf_keywords}</span>
                        </p>
                      )}
                    </div>
                  )}

                  {/* Last Poll Status */}
                  <div className="text-xs border-t border-slate-100 dark:border-slate-800/80 pt-2.5 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className={`font-medium ${statusColor}`}>
                        {!acc.is_complete
                          ? 'Wartet auf Vervollständigung der Zugangsdaten'
                          : acc.last_poll_status === 'ok'
                            ? 'Letzter Abruf erfolgreich'
                            : acc.last_poll_status === 'error'
                              ? 'Abruf-Fehler'
                              : 'Bereit für ersten Abruf'}
                      </p>
                      {acc.last_poll_message && (
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 break-words">
                          {acc.last_poll_message}
                        </p>
                      )}
                    </div>
                    <span className="text-[11px] font-mono text-slate-400 shrink-0 tabular-nums">
                      {formatDateTime(acc.last_polled_at)}
                    </span>
                  </div>

                  {/* Inline Quick Password Prompt (only if password is NOT admin-locked) */}
                  {quickPwAccountId === acc.id && !passwordLockedForViewer && (
                    <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-lg p-3 space-y-2">
                      <p className="text-xs text-amber-800 dark:text-amber-300">
                        Bitte IMAP-Passwort eingeben, um dieses Postfach jetzt abzurufen (wird
                        AES-256-GCM verschlüsselt in der Datenbank gespeichert):
                      </p>
                      <div className="flex items-center gap-2">
                        <input
                          type="password"
                          name="quick_imap_app_password"
                          autoComplete="new-password"
                          spellCheck={false}
                          value={quickPwValue}
                          onChange={(e) => setQuickPwValue(e.target.value)}
                          placeholder="IMAP-Passwort / App-Passwort"
                          className="flex-1 px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-800 rounded-md focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                        />
                        <button
                          type="button"
                          onClick={() => void handlePollSingle(acc, quickPwValue)}
                          disabled={!quickPwValue || isPolling}
                          className="px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md cursor-pointer disabled:opacity-50"
                        >
                          Abrufen
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setQuickPwAccountId(null);
                            setQuickPwValue('');
                          }}
                          className="px-2 py-1.5 text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                        >
                          Abbrechen
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Action Footer */}
                <div className="flex items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                  {!acc.is_complete && acc.can_edit ? (
                    <button
                      type="button"
                      onClick={() => openEditModal(acc)}
                      className="px-3 py-1.5 text-xs font-medium text-white bg-amber-600 hover:bg-amber-700 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      Zugangsdaten ergänzen
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handlePollSingle(acc)}
                      disabled={isPolling || (!acc.is_complete && !acc.can_edit)}
                      className="px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isPolling ? 'animate-spin' : ''}`} />
                      {isPolling ? 'Rufe ab…' : 'Jetzt abrufen'}
                    </button>
                  )}

                  <div className="flex items-center gap-1">
                    {canToggleEnabled && (
                      <button
                        type="button"
                        onClick={() => void handleToggleEnabled(acc)}
                        title={
                          acc.enabled ? 'Automatischen Abruf pausieren' : 'Postfach aktivieren'
                        }
                        className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                      >
                        {acc.enabled ? (
                          <Pause className="w-3.5 h-3.5" />
                        ) : (
                          <Play className="w-3.5 h-3.5" />
                        )}
                      </button>
                    )}

                    {acc.can_edit ? (
                      <button
                        type="button"
                        onClick={() => openEditModal(acc)}
                        title={
                          !isMailAdmin && acc.is_partially_preconfigured
                            ? 'Freigegebene Felder bearbeiten'
                            : 'Postfach bearbeiten'
                        }
                        className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                    ) : (
                      <span
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] text-slate-400 dark:text-slate-500"
                        title="Vom Administrator gesperrt — Änderungen sind nicht zulässig"
                      >
                        <Lock className="w-3 h-3" />
                        Gesperrt
                      </span>
                    )}

                    {acc.can_delete &&
                      (confirmDeleteId === acc.id ? (
                        <div className="flex items-center gap-1 ml-1">
                          <button
                            type="button"
                            onClick={() => void handleDeleteAccount(acc.id)}
                            className="px-2 py-1 text-[11px] font-medium text-white bg-red-600 hover:bg-red-700 rounded cursor-pointer"
                          >
                            Löschen
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2 py-1 text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                          >
                            Nein
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(acc.id)}
                          title="Postfach löschen"
                          className="p-1.5 text-slate-500 hover:text-red-700 dark:hover:text-red-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      ))}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Import History Protocol */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Abruf- &amp; Importprotokoll
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Zuletzt geprüfte E-Mails, übersprungene Duplikate und automatisch erzeugte Dokumente
            </p>
          </div>
          <span className="text-xs font-mono text-slate-400 tabular-nums">
            {logs.length} Einträge
          </span>
        </div>

        {logs.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
            Noch keine E-Mails abgerufen. Sobald ein Postfach geprüft wurde, erscheinen hier alle
            importierten Dokumente.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-950/40">
                  <th className="py-2.5 px-4 font-medium">Zeitpunkt</th>
                  <th className="py-2.5 px-4 font-medium">Postfach</th>
                  <th className="py-2.5 px-4 font-medium">Absender &amp; Betreff</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium">Dokumente / Hinweis</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 text-xs">
                {logs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                    <td className="py-3 px-4 font-mono text-[11px] text-slate-500 whitespace-nowrap tabular-nums">
                      {formatDateTime(log.created_at)}
                    </td>
                    <td className="py-3 px-4 font-medium text-slate-800 dark:text-slate-200 whitespace-nowrap">
                      {log.account_name}
                    </td>
                    <td className="py-3 px-4 max-w-sm">
                      <p className="font-medium text-slate-900 dark:text-slate-100 truncate">
                        {log.message_subject || '(Kein Betreff)'}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {log.message_from}
                        {log.message_date ? ` · ${log.message_date}` : ''}
                      </p>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span
                        className={`font-medium ${
                          log.status === 'imported'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : log.status === 'error'
                              ? 'text-red-700 dark:text-red-400'
                              : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {log.status === 'imported'
                          ? 'Importiert'
                          : log.status === 'error'
                            ? 'Fehler'
                            : 'Übersprungen'}
                      </span>
                    </td>
                    <td className="py-3 px-4">
                      {log.document_ids.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-2">
                          {log.document_ids.map((docId) => (
                            <button
                              key={docId}
                              type="button"
                              onClick={() => onSelectDocument(docId)}
                              className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-400 hover:underline font-medium cursor-pointer"
                            >
                              <FileText className="w-3.5 h-3.5" />
                              Dokument #{docId}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <span className="text-slate-500 dark:text-slate-400">{log.notes}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create / Edit Mailbox Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-2xl max-h-[92vh] flex flex-col shadow-2xl">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {form.id
                    ? !isMailAdmin && editingAccount?.is_partially_preconfigured
                      ? 'Teil-vorkonfiguriertes Postfach vervollständigen'
                      : 'E-Mail-Postfach bearbeiten'
                    : isMailAdmin
                      ? 'E-Mail-Postfach einrichten oder vorkonfigurieren'
                      : 'Neues E-Mail-Postfach verbinden (IMAP)'}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Dokumente aus diesem Postfach werden automatisch dem zugewiesenen Benutzerkonto
                  zugeordnet.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                aria-label="Schließen"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveAccount} className="overflow-y-auto p-5 space-y-5 text-xs">
              {/* Partial Pre-Config Notice for Non-Admin Users */}
              {!isMailAdmin && editingAccount?.is_partially_preconfigured && (
                <div className="rounded-lg border border-teal-200 dark:border-teal-900 bg-teal-50 dark:bg-teal-950/30 p-3.5 text-teal-900 dark:text-teal-200 space-y-1">
                  <p className="font-semibold flex items-center gap-1.5">
                    <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
                    Vom Administrator teil-vorkonfiguriert
                  </p>
                  <p className="text-[11px] leading-relaxed">
                    Mit einem Schloss markierte Felder wurden fest vorgegeben und können nicht
                    geändert werden. Alle übrigen Felder können Sie unabhängig von Ihren
                    Gruppenrechten selbst ausfüllen und speichern.
                  </p>
                </div>
              )}

              {/* Admin Governance & Partial Pre-Configuration Controls */}
              {isMailAdmin && (
                <div className="bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3.5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Zugeordneter Besitzer *
                      </label>
                      <select
                        value={form.owner_id}
                        onChange={(e) => setForm({ ...form, owner_id: Number(e.target.value) })}
                        className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                      >
                        {activeUsers.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.display_name} (@{u.username})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Admin-Sperrmodus für den Benutzer
                      </label>
                      <div className="grid grid-cols-3 gap-1 p-1 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg">
                        {(
                          [
                            ['full', 'Komplett'],
                            ['partial', 'Teilweise'],
                            ['none', 'Frei'],
                          ] as const
                        ).map(([mode, label]) => (
                          <button
                            key={mode}
                            type="button"
                            onClick={() =>
                              setForm((prev) => ({
                                ...prev,
                                lockMode: mode,
                                lockedFields:
                                  mode === 'partial' && prev.lockedFields.length === 0
                                    ? [...DEFAULT_PARTIAL_LOCKED_FIELDS]
                                    : prev.lockedFields,
                              }))
                            }
                            className={`py-1.5 px-2 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                              form.lockMode === mode
                                ? 'bg-teal-700 text-white'
                                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                    {form.lockMode === 'full' ? (
                      <>
                        <span className="font-medium text-amber-700 dark:text-amber-400">
                          Komplett gesperrt:
                        </span>{' '}
                        Der Benutzer sieht dieses Postfach und kann den Abruf auslösen, darf aber
                        keinerlei Einstellungen ändern oder das Postfach löschen.
                      </>
                    ) : form.lockMode === 'partial' ? (
                      <>
                        <span className="font-medium text-teal-700 dark:text-teal-400">
                          Teil-Vorkonfiguration:
                        </span>{' '}
                        Markieren Sie unten per Schloss-Symbol genau die Felder, die gesperrt sein
                        sollen. Unmarkierte Felder bleiben für den Benutzer unabhängig vom
                        Gruppenrecht bearbeitbar (und dürfen hier noch leer bleiben).
                      </>
                    ) : (
                      <>
                        <span className="font-medium text-slate-800 dark:text-slate-200">
                          Ohne Admin-Sperre:
                        </span>{' '}
                        Normales Postfach — der Benutzer darf es bearbeiten, sofern seine Gruppe
                        das Recht „E-Mail-Abruf selbst einrichten &amp; verwalten“ besitzt.
                      </>
                    )}
                  </p>

                  {form.lockMode === 'partial' && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                      <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        Aktuell gesperrt: {form.lockedFields.length} Felder
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={lockConfiguredFieldsAutomatically}
                          className="px-2.5 py-1 text-[11px] font-medium text-teal-800 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-800 hover:bg-teal-100 dark:hover:bg-teal-900/50 rounded-md cursor-pointer"
                        >
                          Ausgefüllte Felder sperren
                        </button>
                        <button
                          type="button"
                          onClick={() => setForm((prev) => ({ ...prev, lockedFields: [] }))}
                          className="px-2.5 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                        >
                          Alle entsperren
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Quick Provider Presets */}
              {!form.id && (
                <div className="space-y-2">
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Anbieter-Vorlage (optional)
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {PROVIDER_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => applyPreset(preset)}
                        className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-teal-600 hover:text-teal-700 dark:hover:text-teal-400 transition-colors cursor-pointer"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                  {selectedPresetHint && (
                    <p className="text-[11px] text-teal-800 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/30 border border-teal-200/70 dark:border-teal-900 rounded-md px-3 py-2">
                      {selectedPresetHint}
                    </p>
                  )}
                </div>
              )}

              {/* Connection Details */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  {renderFieldLabel('Bezeichnung', 'name', true)}
                  <input
                    type="text"
                    required
                    disabled={isFieldDisabledForViewer('name')}
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="z. B. Rechnungen Privat"
                    className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30 disabled:opacity-60 disabled:bg-slate-100 dark:disabled:bg-slate-900"
                  />
                </div>
                <div>
                  {renderFieldLabel('E-Mail-Adresse', 'email_address')}
                  <input
                    type="email"
                    disabled={isFieldDisabledForViewer('email_address')}
                    value={form.email_address}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        email_address: e.target.value,
                        imap_username:
                          !isFieldDisabledForViewer('imap_username') &&
                          (!prev.imap_username || prev.imap_username === prev.email_address)
                            ? e.target.value
                            : prev.imap_username,
                      }))
                    }
                    placeholder="name@beispiel.de"
                    className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30 disabled:opacity-60 disabled:bg-slate-100 dark:disabled:bg-slate-900"
                  />
                </div>

                <div>
                  {renderFieldLabel('IMAP-Server (Host)', 'imap_host', hostRequired)}
                  <input
                    type="text"
                    name="imap_server_host"
                    autoComplete="off"
                    spellCheck={false}
                    required={hostRequired}
                    disabled={isFieldDisabledForViewer('imap_host')}
                    value={form.imap_host}
                    onChange={(e) => setForm({ ...form, imap_host: e.target.value })}
                    placeholder="imap.gmx.net"
                    className="w-full px-3 py-2 font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30 disabled:opacity-60 disabled:bg-slate-100 dark:disabled:bg-slate-900"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    {renderFieldLabel('Port', 'imap_port', true)}
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      required
                      disabled={isFieldDisabledForViewer('imap_port')}
                      value={form.imap_port}
                      onChange={(e) =>
                        setForm({ ...form, imap_port: Number(e.target.value) || 993 })
                      }
                      className="w-full px-3 py-2 font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30 disabled:opacity-60 disabled:bg-slate-100 dark:disabled:bg-slate-900"
                    />
                  </div>
                  <div>
                    {renderFieldLabel('Verschlüsselung', 'imap_security')}
                    <select
                      disabled={isFieldDisabledForViewer('imap_security')}
                      value={form.imap_security}
                      onChange={(e) => {
                        const sec = e.target.value as ImapSecurityMode;
                        setForm((prev) => ({
                          ...prev,
                          imap_security: sec,
                          imap_port: isFieldDisabledForViewer('imap_port')
                            ? prev.imap_port
                            : sec === 'tls'
                              ? 993
                              : 143,
                        }));
                      }}
                      className="w-full px-2.5 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30 disabled:opacity-60 disabled:bg-slate-100 dark:disabled:bg-slate-900"
                    >
                      <option value="tls">SSL / TLS (993)</option>
                      <option value="starttls">STARTTLS (143)</option>
                      <option value="none">Keine</option>
                    </select>
                  </div>
                </div>

                <div>
                  {renderFieldLabel('IMAP-Benutzername', 'imap_username', usernameRequired)}
                  <input
                    type="text"
                    name="imap_mailbox_user"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    required={usernameRequired}
                    disabled={isFieldDisabledForViewer('imap_username')}
                    value={form.imap_username}
                    onChange={(e) => setForm({ ...form, imap_username: e.target.value })}
                    placeholder={
                      isAdminPartialMode && !form.lockedFields.includes('imap_username')
                        ? 'Leer lassen (Benutzer trägt selbst ein)'
                        : 'name@beispiel.de'
                    }
                    className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30 disabled:opacity-60 disabled:bg-slate-100 dark:disabled:bg-slate-900"
                  />
                </div>

                <div>
                  {renderFieldLabel(
                    form.id
                      ? 'IMAP-Passwort (leer = unverändert)'
                      : 'IMAP-Passwort / App-Passwort',
                    'password',
                    passwordRequired
                  )}
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      name="imap_app_password"
                      autoComplete="new-password"
                      spellCheck={false}
                      required={passwordRequired}
                      disabled={isFieldDisabledForViewer('password')}
                      value={form.password}
                      onChange={(e) => setForm({ ...form, password: e.target.value })}
                      placeholder={
                        isFieldDisabledForViewer('password')
                          ? 'Vom Administrator festgelegt'
                          : isAdminPartialMode && !form.lockedFields.includes('password')
                            ? 'Leer lassen (Benutzer trägt selbst ein)'
                            : form.id
                              ? 'Neues Passwort (optional)'
                              : 'Passwort oder App-Passwort'
                      }
                      className="w-full pl-3 pr-9 py-2 font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30 disabled:opacity-60 disabled:bg-slate-100 dark:disabled:bg-slate-900"
                    />
                    {!isFieldDisabledForViewer('password') && (
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        title={showPassword ? 'Passwort verbergen' : 'Passwort anzeigen'}
                        aria-label={showPassword ? 'Passwort verbergen' : 'Passwort anzeigen'}
                        className="absolute inset-y-0 right-0 px-2.5 flex items-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                      >
                        {showPassword ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    )}
                  </div>
                  {form.password.length > 0 &&
                    (form.password !== form.password.trim() ||
                      /[\u200B-\u200D\uFEFF\r\n]/.test(form.password)) && (
                      <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-amber-700 dark:text-amber-400">
                        <span>Passwort enthält Leerzeichen oder unsichtbare Zeichen am Rand.</span>
                        <button
                          type="button"
                          onClick={() =>
                            setForm((prev) => ({
                              ...prev,
                              password: prev.password.replace(/[\u200B-\u200D\uFEFF\r\n]/g, '').trim(),
                            }))
                          }
                          className="underline font-medium hover:text-amber-900 dark:hover:text-amber-200 cursor-pointer shrink-0"
                        >
                          Bereinigen
                        </button>
                      </div>
                    )}
                </div>
              </div>

              {/* Connection Test & Live Folder Discovery */}
              <div className="bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <p className="font-medium text-slate-800 dark:text-slate-200">
                      IMAP-Verbindung prüfen &amp; Ordner laden
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Testet Anmeldung &amp; Verschlüsselung und zeigt alle verfügbaren IMAP-Ordner zur Auswahl an.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleTestConnection()}
                    disabled={testing || !form.imap_host.trim() || !form.imap_username.trim()}
                    className="px-3 py-1.5 text-xs font-medium text-teal-800 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-800 hover:bg-teal-100 dark:hover:bg-teal-900/50 rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${testing ? 'animate-spin' : ''}`} />
                    {testing ? 'Prüfe…' : 'Verbindung testen'}
                  </button>
                </div>

                {testError && (
                  <div className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-2.5 text-[11px] text-red-700 dark:text-red-300 flex items-start gap-2">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span className="leading-relaxed break-words">{testError}</span>
                  </div>
                )}

                {testResult && (() => {
                  const statusByPath = new Map(
                    (testResult.selectedFolders || []).map((s) => [s.path, s])
                  );
                  const missingFolders = (testResult.selectedFolders || []).filter(
                    (s) => !s.exists
                  );
                  const searchQuery = folderSearch.trim().toLowerCase();
                  const visibleDiscovered = searchQuery
                    ? discoveredFolders.filter(
                        (f) =>
                          f.path.toLowerCase().includes(searchQuery) ||
                          f.name.toLowerCase().includes(searchQuery) ||
                          (f.specialUse &&
                            (IMAP_SPECIAL_USE_LABELS[f.specialUse] || '')
                              .toLowerCase()
                              .includes(searchQuery))
                      )
                    : discoveredFolders;
                  const folderLocked = isFieldDisabledForViewer('folder');

                  return (
                    <div className="space-y-2.5 pt-1 border-t border-slate-200/80 dark:border-slate-800">
                      <div className="text-[11px] text-emerald-700 dark:text-emerald-400 flex items-start gap-2">
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span>
                          Verbunden in{' '}
                          <span className="font-mono tabular-nums">{testResult.latencyMs} ms</span> ·{' '}
                          <span className="font-mono tabular-nums">{testResult.folders.length}</span>{' '}
                          verfügbare Ordner gefunden · Gewählte Ordner (
                          <span className="font-mono tabular-nums">
                            {testResult.selectedFolders?.length || 1}
                          </span>
                          ):{' '}
                          <span className="font-mono tabular-nums">{testResult.totalMessages}</span>{' '}
                          E-Mails (
                          <span className="font-mono tabular-nums">
                            {testResult.unseenMessages}
                          </span>{' '}
                          ungelesen)
                        </span>
                      </div>

                      {missingFolders.length > 0 && (
                        <div className="text-[11px] text-amber-700 dark:text-amber-400 flex items-start gap-1.5">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span>
                            Nicht auf dem Server gefunden:{' '}
                            <span className="font-mono">
                              {missingFolders.map((m) => m.path).join(', ')}
                            </span>
                            . Wählen Sie den exakten Ordnernamen aus der Liste unten aus.
                          </span>
                        </div>
                      )}

                      {discoveredFolders.length > 0 && (
                        <div className="space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="text-[11px] font-medium text-slate-700 dark:text-slate-300">
                              Verfügbare IMAP-Ordner ({discoveredFolders.length})
                              {folderLocked
                                ? ' · Feld vom Administrator gesperrt'
                                : ' · Zum Überwachen anhaken'}
                            </p>
                            {discoveredFolders.length > 6 && (
                              <input
                                type="search"
                                value={folderSearch}
                                onChange={(e) => setFolderSearch(e.target.value)}
                                placeholder="Ordner filtern…"
                                className="w-44 px-2.5 py-1 text-[11px] bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                              />
                            )}
                          </div>

                          <div className="max-h-52 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200/80 dark:divide-slate-800">
                            {visibleDiscovered.length === 0 ? (
                              <p className="px-3 py-2.5 text-[11px] text-slate-500 dark:text-slate-400">
                                Kein Ordner passt zu „{folderSearch}“.
                              </p>
                            ) : (
                              visibleDiscovered.map((f) => {
                                const normalizedPath =
                                  f.path.toUpperCase() === 'INBOX' ? 'INBOX' : f.path;
                                const isChecked =
                                  selectedMonitoredFolders.includes(normalizedPath);
                                const isSelectable = f.selectable !== false;
                                const isDisabled =
                                  folderLocked ||
                                  !isSelectable ||
                                  (isChecked && selectedMonitoredFolders.length <= 1);
                                const status =
                                  statusByPath.get(f.path) || statusByPath.get(normalizedPath);
                                const specialLabel = f.specialUse
                                  ? IMAP_SPECIAL_USE_LABELS[f.specialUse] || null
                                  : null;

                                return (
                                  <label
                                    key={f.path}
                                    className={`flex items-center justify-between gap-3 px-3 py-2 text-xs transition-colors ${
                                      isDisabled
                                        ? 'opacity-65 cursor-not-allowed'
                                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer'
                                    } ${isChecked ? 'bg-teal-50/40 dark:bg-teal-950/25' : ''}`}
                                  >
                                    <span className="flex items-center gap-2.5 min-w-0">
                                      <input
                                        type="checkbox"
                                        checked={isChecked}
                                        disabled={isDisabled}
                                        onChange={() => toggleMonitoredFolder(f.path)}
                                        className="rounded text-teal-700 shrink-0"
                                      />
                                      <span className="font-mono text-[11px] text-slate-900 dark:text-slate-100 truncate">
                                        {f.path}
                                      </span>
                                      {specialLabel && (
                                        <span className="text-[11px] text-slate-400 dark:text-slate-500 whitespace-nowrap">
                                          · {specialLabel}
                                        </span>
                                      )}
                                      {!isSelectable && (
                                        <span className="text-[11px] text-slate-400 dark:text-slate-500 whitespace-nowrap">
                                          · Nur Oberordner
                                        </span>
                                      )}
                                    </span>

                                    {status && status.exists && (
                                      <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">
                                        {status.totalMessages} ({status.unseenMessages} neu)
                                      </span>
                                    )}
                                  </label>
                                );
                              })
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>

              {/* Folder, Polling & Actions */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="sm:col-span-2 space-y-2">
                  {renderFieldLabel('Überwachte IMAP-Ordner', 'folder')}

                  {/* Selected monitored folders */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {selectedMonitoredFolders.map((folderPath) => {
                      const canRemove =
                        !isFieldDisabledForViewer('folder') && selectedMonitoredFolders.length > 1;
                      return (
                        <span
                          key={folderPath}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-mono bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-slate-800 dark:text-slate-100"
                        >
                          <FolderOpen className="w-3 h-3 text-teal-700 dark:text-teal-400 shrink-0" />
                          <span>{folderPath}</span>
                          {canRemove && (
                            <button
                              type="button"
                              onClick={() => removeMonitoredFolder(folderPath)}
                              aria-label={`Ordner ${folderPath} entfernen`}
                              className="text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          )}
                        </span>
                      );
                    })}
                  </div>

                  {/* Manual add input (works before and after connection test) */}
                  {!isFieldDisabledForViewer('folder') && (
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={manualFolderDraft}
                        onChange={(e) => setManualFolderDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            addManualFolders();
                          }
                        }}
                        list={discoveredFolders.length > 0 ? 'imap-discovered-folders' : undefined}
                        placeholder="Weiteren Ordner manuell eintragen (z. B. Rechnungen, Verträge/2026)…"
                        className="flex-1 px-3 py-2 font-mono text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                      />
                      <button
                        type="button"
                        onClick={addManualFolders}
                        disabled={!manualFolderDraft.trim()}
                        className="px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-45 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                      >
                        Hinzufügen
                      </button>
                    </div>
                  )}
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Mehrere Ordner können kommagetrennt eingetragen oder nach dem Verbindungstest direkt aus der Server-Liste angehakt werden.
                  </p>
                  {discoveredFolders.length > 0 && (
                    <datalist id="imap-discovered-folders">
                      {discoveredFolders
                        .filter((f) => f.selectable !== false)
                        .map((f) => (
                          <option key={f.path} value={f.path} />
                        ))}
                    </datalist>
                  )}
                </div>

                <div>
                  {renderFieldLabel('Automatischer Abruf', 'auto_poll_minutes')}
                  <select
                    disabled={isFieldDisabledForViewer('auto_poll_minutes')}
                    value={form.auto_poll_minutes}
                    onChange={(e) =>
                      setForm({ ...form, auto_poll_minutes: Number(e.target.value) })
                    }
                    className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30 disabled:opacity-60 disabled:bg-slate-100 dark:disabled:bg-slate-900"
                  >
                    {POLL_INTERVAL_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  {renderFieldLabel('Aktion nach erfolgreichem Import', 'post_action')}
                  <select
                    disabled={isFieldDisabledForViewer('post_action')}
                    value={form.post_action}
                    onChange={(e) =>
                      setForm({ ...form, post_action: e.target.value as MailPostAction })
                    }
                    className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30 disabled:opacity-60 disabled:bg-slate-100 dark:disabled:bg-slate-900"
                  >
                    <option value="mark_read">Als gelesen markieren</option>
                    <option value="move_folder">In Zielordner verschieben</option>
                    <option value="none">E-Mail unverändert lassen</option>
                    <option value="delete">E-Mail vom Server löschen</option>
                  </select>
                </div>

                {form.post_action === 'move_folder' && (
                  <div>
                    {renderFieldLabel(
                      'Zielordner',
                      'move_to_folder',
                      !isAdminPartialMode || form.lockedFields.includes('move_to_folder')
                    )}
                    <input
                      type="text"
                      required={
                        !isAdminPartialMode || form.lockedFields.includes('move_to_folder')
                      }
                      disabled={isFieldDisabledForViewer('move_to_folder')}
                      value={form.move_to_folder}
                      onChange={(e) => setForm({ ...form, move_to_folder: e.target.value })}
                      list={discoveredFolders.length > 0 ? 'imap-discovered-folders' : undefined}
                      placeholder="z. B. Archivium oder INBOX/Archiviert"
                      className="w-full px-3 py-2 font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30 disabled:opacity-60 disabled:bg-slate-100 dark:disabled:bg-slate-900"
                    />
                  </div>
                )}

                <div>
                  {renderFieldLabel('Standard-Tag für importierte Dokumente', 'default_tag_id')}
                  <select
                    disabled={isFieldDisabledForViewer('default_tag_id')}
                    value={form.default_tag_id ?? ''}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        default_tag_id: e.target.value ? Number(e.target.value) : null,
                      })
                    }
                    className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30 disabled:opacity-60 disabled:bg-slate-100 dark:disabled:bg-slate-900"
                  >
                    <option value="">Kein Standard-Tag</option>
                    {tags.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>

                {!isMailAdmin && (
                  <div>
                    <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Automatische Dokument-Zuordnung (Eigentümer)
                    </label>
                    <div className="px-3 py-2 bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300">
                      {currentUser.display_name} (@{currentUser.username})
                    </div>
                  </div>
                )}
              </div>

              {/* IMAP Tagging & Deduplication (Layer 4, Paperless-compatible) */}
              <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 space-y-3">
                <div>
                  <p className="font-medium text-slate-800 dark:text-slate-200">
                    IMAP-Tags (Duplikatschutz direkt am Mailserver)
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Zusätzlich zur Datenbank-Prüfung können importierte E-Mails direkt auf dem
                    IMAP-Server getaggt und bereits getaggte E-Mails (z. B. aus Paperless) beim
                    Abruf automatisch übersprungen werden.
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    {renderFieldLabel('IMAP-Tag nach Import setzen (optional)', 'imap_tag')}
                    <input
                      type="text"
                      disabled={isFieldDisabledForViewer('imap_tag')}
                      value={form.imap_tag}
                      onChange={(e) => setForm({ ...form, imap_tag: e.target.value })}
                      placeholder="z. B. archivium oder paperless"
                      className="w-full px-3 py-2 font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30 disabled:opacity-60 disabled:bg-slate-100 dark:disabled:bg-slate-900"
                    />
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                      Wird nach erfolgreichem Import gesetzt und beim nächsten Abruf automatisch
                      übersprungen (ohne Leerzeichen).
                    </p>
                  </div>
                  <div>
                    {renderFieldLabel(
                      'E-Mails mit IMAP-Tags überspringen (optional)',
                      'skip_imap_tags'
                    )}
                    <input
                      type="text"
                      disabled={isFieldDisabledForViewer('skip_imap_tags')}
                      value={form.skip_imap_tags}
                      onChange={(e) => setForm({ ...form, skip_imap_tags: e.target.value })}
                      placeholder="z. B. paperless, archivium"
                      className="w-full px-3 py-2 font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30 disabled:opacity-60 disabled:bg-slate-100 dark:disabled:bg-slate-900"
                    />
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                      Kommagetrennt. E-Mails mit einem dieser IMAP-Tags werden direkt serverseitig
                      ausgelassen.
                    </p>
                  </div>
                </div>
              </div>

              {/* Optional Filters */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  {renderFieldLabel('Absender-Filter (optional, kommagetrennt)', 'sender_filter')}
                  <input
                    type="text"
                    disabled={isFieldDisabledForViewer('sender_filter')}
                    value={form.sender_filter}
                    onChange={(e) => setForm({ ...form, sender_filter: e.target.value })}
                    placeholder="z. B. rechnung@, @telekom.de"
                    className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30 disabled:opacity-60 disabled:bg-slate-100 dark:disabled:bg-slate-900"
                  />
                </div>
                <div>
                  {renderFieldLabel('Betreff-Filter (optional, kommagetrennt)', 'subject_filter')}
                  <input
                    type="text"
                    disabled={isFieldDisabledForViewer('subject_filter')}
                    value={form.subject_filter}
                    onChange={(e) => setForm({ ...form, subject_filter: e.target.value })}
                    placeholder="z. B. Rechnung, Vertrag, Bescheid"
                    className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30 disabled:opacity-60 disabled:bg-slate-100 dark:disabled:bg-slate-900"
                  />
                </div>
              </div>

              {/* Behavior Checkboxes */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={isFieldDisabledForViewer('only_unread')}
                    checked={form.only_unread}
                    onChange={(e) => setForm({ ...form, only_unread: e.target.checked })}
                    className="mt-0.5 rounded border-slate-300 text-teal-700 focus:ring-teal-600 disabled:opacity-50"
                  />
                  <span>
                    <span className="font-medium text-slate-800 dark:text-slate-200 inline-flex items-center flex-wrap">
                      Nur ungelesene E-Mails abrufen
                      {renderCheckboxLockToggle('only_unread')}
                    </span>
                    <span className="text-[11px] text-slate-500 block">
                      Empfohlen, um gezielt neue Eingänge zu erfassen.
                    </span>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={isFieldDisabledForViewer('save_matching_email_as_pdf')}
                    checked={form.save_matching_email_as_pdf}
                    onChange={(e) =>
                      setForm({ ...form, save_matching_email_as_pdf: e.target.checked })
                    }
                    className="mt-0.5 rounded border-slate-300 text-teal-700 focus:ring-teal-600 disabled:opacity-50"
                  />
                  <span>
                    <span className="font-medium text-slate-800 dark:text-slate-200 inline-flex items-center flex-wrap">
                      Ausnahme: E-Mails ohne Anhang als PDF sichern
                      {renderCheckboxLockToggle('save_matching_email_as_pdf')}
                    </span>
                    <span className="text-[11px] text-slate-500 block">
                      Standardmäßig werden nur Anhänge importiert. Aktivieren, um E-Mails ohne
                      Anhang nur bei passendem Absender <strong>und</strong> Schlagwort zu sichern.
                    </span>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={isFieldDisabledForViewer('run_ai_pipeline')}
                    checked={form.run_ai_pipeline}
                    onChange={(e) => setForm({ ...form, run_ai_pipeline: e.target.checked })}
                    className="mt-0.5 rounded border-slate-300 text-teal-700 focus:ring-teal-600 disabled:opacity-50"
                  />
                  <span>
                    <span className="font-medium text-slate-800 dark:text-slate-200 inline-flex items-center flex-wrap">
                      KI-Analyse automatisch ausführen
                      {renderCheckboxLockToggle('run_ai_pipeline')}
                    </span>
                    <span className="text-[11px] text-slate-500 block">
                      {aiEnabled
                        ? 'Kategorisierung, Vektor-Suche & Kalender-Erkennung.'
                        : 'Wird aktiv, sobald eine KI-API konfiguriert ist.'}
                    </span>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={isFieldDisabledForViewer('enabled')}
                    checked={form.enabled}
                    onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
                    className="mt-0.5 rounded border-slate-300 text-teal-700 focus:ring-teal-600 disabled:opacity-50"
                  />
                  <span>
                    <span className="font-medium text-slate-800 dark:text-slate-200 inline-flex items-center flex-wrap">
                      Postfach aktiviert
                      {renderCheckboxLockToggle('enabled')}
                    </span>
                    <span className="text-[11px] text-slate-500 block">
                      Nimmt am automatischen Hintergrundabruf teil.
                    </span>
                  </span>
                </label>
              </div>

              {form.save_matching_email_as_pdf && (
                <div className="bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 space-y-3">
                  <div>
                    <p className="font-medium text-slate-800 dark:text-slate-200">
                      Regel für E-Mails ohne Anhang (Absender UND Schlagwort)
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      Eine E-Mail ohne Anhang wird ausschließlich dann als PDF importiert, wenn der
                      Absender auf deiner Liste steht <strong>und</strong> mindestens eines deiner
                      Schlagwörter im Betreff oder E-Mail-Text vorkommt.
                    </p>
                  </div>

                  <div>
                    {renderFieldLabel(
                      'Erlaubte Absender-E-Mails / Domains (komma- oder zeilengetrennt)',
                      'email_pdf_senders'
                    )}
                    <textarea
                      rows={2}
                      disabled={isFieldDisabledForViewer('email_pdf_senders')}
                      value={form.email_pdf_senders}
                      onChange={(e) => setForm({ ...form, email_pdf_senders: e.target.value })}
                      placeholder="z. B. rechnung@amazon.de, service@paypal.de, @telekom.de"
                      className="w-full px-3 py-2 font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30 disabled:opacity-60 disabled:bg-slate-100 dark:disabled:bg-slate-900"
                    />
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                      Exakte Adresse (z. B. <span className="font-mono">billing@firma.de</span>)
                      oder ganze Domain (z. B. <span className="font-mono">@telekom.de</span>).
                    </p>
                  </div>

                  <div>
                    <div className="flex items-center justify-between gap-2">
                      {renderFieldLabel(
                        'Schlagwörter in Betreff oder E-Mail-Text (komma- oder zeilengetrennt)',
                        'email_pdf_keywords'
                      )}
                      {!isFieldDisabledForViewer('email_pdf_keywords') && (
                        <button
                          type="button"
                          onClick={() =>
                            setForm({ ...form, email_pdf_keywords: DEFAULT_EMAIL_PDF_KEYWORDS })
                          }
                          className="text-[11px] text-teal-700 dark:text-teal-400 hover:underline cursor-pointer shrink-0 mb-1"
                        >
                          Beispiele einfügen
                        </button>
                      )}
                    </div>
                    <textarea
                      rows={2}
                      disabled={isFieldDisabledForViewer('email_pdf_keywords')}
                      value={form.email_pdf_keywords}
                      onChange={(e) => setForm({ ...form, email_pdf_keywords: e.target.value })}
                      placeholder="z. B. Rechnung, Quittung, Beleg, Zahlungsbestätigung"
                      className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30 disabled:opacity-60 disabled:bg-slate-100 dark:disabled:bg-slate-900"
                    />
                  </div>

                  {(!form.email_pdf_senders.trim() || !form.email_pdf_keywords.trim()) && (
                    <p className="text-[11px] text-amber-700 dark:text-amber-400">
                      Hinweis: Solange die Absender-Liste oder die Schlagwort-Liste leer ist,
                      werden keine E-Mails ohne Anhang importiert.
                    </p>
                  )}
                </div>
              )}

              {formError && (
                <div className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-3 text-red-700 dark:text-red-300 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                >
                  Abbrechen
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                >
                  {saving
                    ? 'Speichere…'
                    : form.id
                      ? 'Änderungen speichern'
                      : 'Postfach speichern'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Admin Bulk Mailbox Import Modal (CSV / JSON) */}
      {importModalOpen && isMailAdmin && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl w-full max-w-2xl max-h-[92vh] flex flex-col shadow-2xl">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  E-Mail-Postfächer importieren &amp; Benutzern zuordnen (Admin)
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Importieren Sie ein oder mehrere Postfächer per CSV oder JSON — wahlweise
                  komplett gesperrt oder als Teil-Vorkonfiguration.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setImportModalOpen(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                aria-label="Schließen"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={(e) => void handleBulkImportSubmit(e)}
              className="overflow-y-auto p-5 space-y-4 text-xs"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Standard-Besitzer (falls nicht pro Zeile angegeben)
                  </label>
                  <select
                    value={importDefaultOwnerId}
                    onChange={(e) => setImportDefaultOwnerId(e.target.value)}
                    className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  >
                    {activeUsers.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.display_name} (@{u.username})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Sperrmodus beim Import
                  </label>
                  <select
                    value={importLockMode}
                    onChange={(e) =>
                      setImportLockMode(e.target.value as 'full' | 'configured')
                    }
                    className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  >
                    <option value="full">
                      Komplett gesperrt (Benutzer darf nichts ändern)
                    </option>
                    <option value="configured">
                      Teil-Vorkonfiguration (nur ausgefüllte Felder sperren)
                    </option>
                  </select>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="font-medium text-slate-700 dark:text-slate-300">
                    CSV- oder JSON-Daten
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-md cursor-pointer">
                      Datei laden (.csv / .json)
                      <input
                        type="file"
                        accept=".csv,.json,text/csv,application/json"
                        onChange={handleImportFileChange}
                        className="hidden"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setImportRawText(SAMPLE_CSV_IMPORT);
                        setImportLockMode('configured');
                        setImportError(null);
                      }}
                      className="text-[11px] text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                    >
                      CSV-Beispiel
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setImportRawText(SAMPLE_JSON_IMPORT);
                        setImportLockMode('configured');
                        setImportError(null);
                      }}
                      className="text-[11px] text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                    >
                      JSON-Beispiel
                    </button>
                  </div>
                </div>

                <textarea
                  rows={8}
                  value={importRawText}
                  onChange={(e) => {
                    setImportRawText(e.target.value);
                    setImportError(null);
                  }}
                  placeholder="CSV mit Kopfzeile (z. B. owner_username,name,imap_host,imap_port,imap_security,imap_username,password) oder JSON-Array einfügen…"
                  className="w-full px-3 py-2 font-mono text-[11px] bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                />

                <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                  <span>
                    {parsedBulk.error ? (
                      <span className="text-red-600 dark:text-red-400">{parsedBulk.error}</span>
                    ) : parsedBulk.accounts.length > 0 ? (
                      <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                        {parsedBulk.accounts.length} Postfach/Postfächer erkannt
                      </span>
                    ) : (
                      'Spalte „owner_username“ ordnet jede Zeile direkt dem jeweiligen Benutzer zu.'
                    )}
                  </span>
                </div>
              </div>

              {importError && (
                <div className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-3 text-red-700 dark:text-red-300 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{importError}</span>
                </div>
              )}

              {importResult && (
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3.5 space-y-2">
                  <p className="font-semibold text-slate-900 dark:text-slate-100">
                    Import abgeschlossen: {importResult.importedCount} Postfach/Postfächer angelegt
                  </p>
                  {importResult.errors.length > 0 && (
                    <ul className="list-disc pl-4 text-red-600 dark:text-red-400 space-y-0.5">
                      {importResult.errors.map((errLine, idx) => (
                        <li key={idx}>{errLine}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setImportModalOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                >
                  Schließen
                </button>
                <button
                  type="submit"
                  disabled={importing || parsedBulk.accounts.length === 0 || Boolean(parsedBulk.error)}
                  className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                >
                  {importing
                    ? 'Importiert…'
                    : `${parsedBulk.accounts.length} Postfach/Postfächer importieren`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
