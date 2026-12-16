import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Edit3,
  FileText,
  FolderOpen,
  KeyRound,
  Mail,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Sparkles,
  Tag,
  Trash2,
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
  MailPollResult,
  MailPostAction,
  SecretVaultStatus,
  TagItem,
} from '../types';

interface MailAccountsViewProps {
  currentUser: AuthUser;
  users: DirectoryUser[];
  tags: TagItem[];
  canWrite: boolean;
  canAssign: boolean;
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
  email_pdf_keywords: string;
  post_action: MailPostAction;
  move_to_folder: string;
  auto_poll_minutes: number;
  run_ai_pipeline: boolean;
  default_tag_id: number | null;
  enabled: boolean;
  owner_id: number;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return 'Noch nie';
  const d = new Date(iso);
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

export function MailAccountsView({
  currentUser,
  users,
  tags,
  canWrite,
  canAssign,
  aiEnabled,
  onSelectDocument,
  onWorkspaceRefresh,
}: MailAccountsViewProps) {
  const [accounts, setAccounts] = useState<EmailAccountRecord[]>([]);
  const [logs, setLogs] = useState<EmailImportLogRecord[]>([]);
  const [secretVault, setSecretVault] = useState<SecretVaultStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [pollingId, setPollingId] = useState<number | null>(null);
  const [pollingAll, setPollingAll] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  // Inline password prompt for accounts whose runtime password was cleared after restart
  const [quickPwAccountId, setQuickPwAccountId] = useState<number | null>(null);
  const [quickPwValue, setQuickPwValue] = useState('');

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [selectedPresetHint, setSelectedPresetHint] = useState<string | null>(null);
  const [form, setForm] = useState<AccountFormState>(() => createEmptyForm(currentUser, aiEnabled));
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Live IMAP test & folder discovery inside modal
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ImapTestResult | null>(null);
  const [discoveredFolders, setDiscoveredFolders] = useState<ImapFolderInfo[]>([]);

  function createEmptyForm(user: AuthUser, aiOn: boolean, preset?: ProviderPreset): AccountFormState {
    return {
      id: null,
      name: preset && preset.id !== 'custom' ? `${preset.label} Postfach` : '',
      email_address: user.email || '',
      imap_host: preset?.imap_host || '',
      imap_port: preset?.imap_port || 993,
      imap_security: preset?.imap_security || 'tls',
      imap_username: user.email || '',
      password: '',
      folder: 'INBOX',
      only_unread: true,
      sender_filter: '',
      subject_filter: '',
      attachment_only: true,
      save_matching_email_as_pdf: true,
      email_pdf_keywords: DEFAULT_EMAIL_PDF_KEYWORDS,
      post_action: 'mark_read',
      move_to_folder: 'Archivium',
      auto_poll_minutes: 15,
      run_ai_pipeline: aiOn,
      default_tag_id: null,
      enabled: true,
      owner_id: user.id,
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
      }>('/api/v1/mail-accounts');
      setAccounts(data.accounts);
      setLogs(data.logs);
      if (data.secretVault) {
        setSecretVault(data.secretVault);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'E-Mail-Postfächer konnten nicht geladen werden.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMailData();
  }, [loadMailData]);

  function openCreateModal(preset?: ProviderPreset) {
    setForm(createEmptyForm(currentUser, aiEnabled, preset));
    setSelectedPresetHint(preset?.hint || null);
    setFormError(null);
    setTestResult(null);
    setDiscoveredFolders([]);
    setModalOpen(true);
  }

  function openEditModal(account: EmailAccountRecord) {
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
      attachment_only: account.attachment_only,
      save_matching_email_as_pdf: account.save_matching_email_as_pdf ?? true,
      email_pdf_keywords: account.email_pdf_keywords || DEFAULT_EMAIL_PDF_KEYWORDS,
      post_action: account.post_action,
      move_to_folder: account.move_to_folder,
      auto_poll_minutes: account.auto_poll_minutes,
      run_ai_pipeline: account.run_ai_pipeline,
      default_tag_id: account.default_tag_id,
      enabled: account.enabled,
      owner_id: account.owner_id,
    });
    setSelectedPresetHint(null);
    setFormError(null);
    setTestResult(null);
    setDiscoveredFolders([]);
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

  async function handleTestConnection() {
    setTesting(true);
    setFormError(null);
    setTestResult(null);
    try {
      const res = await apiRequest<ImapTestResult>('/api/v1/mail-accounts/test', {
        method: 'POST',
        body: JSON.stringify({
          account_id: form.id || undefined,
          imap_host: form.imap_host,
          imap_port: form.imap_port,
          imap_security: form.imap_security,
          imap_username: form.imap_username,
          password: form.password || undefined,
          folder: form.folder,
        }),
      });
      setTestResult(res);
      setDiscoveredFolders(res.folders);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Verbindungstest fehlgeschlagen.');
    } finally {
      setTesting(false);
    }
  }

  async function handleSaveAccount(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    try {
      const payload = {
        name: form.name,
        email_address: form.email_address,
        imap_host: form.imap_host,
        imap_port: Number(form.imap_port),
        imap_security: form.imap_security,
        imap_username: form.imap_username,
        password: form.password.length > 0 ? form.password : undefined,
        folder: form.folder,
        only_unread: form.only_unread,
        sender_filter: form.sender_filter,
        subject_filter: form.subject_filter,
        attachment_only: form.attachment_only,
        save_matching_email_as_pdf: form.save_matching_email_as_pdf,
        email_pdf_keywords: form.email_pdf_keywords,
        post_action: form.post_action,
        move_to_folder: form.move_to_folder,
        auto_poll_minutes: Number(form.auto_poll_minutes),
        run_ai_pipeline: form.run_ai_pipeline,
        default_tag_id: form.default_tag_id,
        enabled: form.enabled,
        owner_id: canAssign ? form.owner_id : currentUser.id,
      };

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
          text: `Postfach „${form.name}“ wurde eingerichtet. Neue Dokumente werden automatisch zugeordnet.`,
        });
      }

      setModalOpen(false);
      await loadMailData();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Postfach konnte nicht gespeichert werden.');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleEnabled(account: EmailAccountRecord) {
    setBanner(null);
    try {
      await apiRequest(`/api/v1/mail-accounts/${account.id}`, {
        method: 'PUT',
        body: JSON.stringify({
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
          attachment_only: account.attachment_only,
          save_matching_email_as_pdf: account.save_matching_email_as_pdf,
          email_pdf_keywords: account.email_pdf_keywords,
          post_action: account.post_action,
          move_to_folder: account.move_to_folder,
          auto_poll_minutes: account.auto_poll_minutes,
          run_ai_pipeline: account.run_ai_pipeline,
          default_tag_id: account.default_tag_id,
          enabled: !account.enabled,
          owner_id: account.owner_id,
        }),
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
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Postfach konnte nicht gelöscht werden.',
      });
    }
  }

  async function handlePollSingle(account: EmailAccountRecord, overridePassword?: string) {
    if (!account.has_password && !overridePassword) {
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
        setBanner({ type: 'error', text: 'Keine aktiven eigenen Postfächer zum Abrufen gefunden.' });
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

  const ownEnabledAccounts = accounts.filter((a) => a.owner_id === currentUser.id && a.enabled);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            E-Mail-Postfächer (IMAP-Dokumentenabruf)
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            Verbinden Sie Ihr IMAP-Postfach, um Rechnungen, PDFs und Belege automatisch abzurufen und direkt Ihrem Benutzerkonto zuzuordnen.
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {canWrite && ownEnabledAccounts.length > 0 && (
            <button
              type="button"
              onClick={() => void handlePollAll()}
              disabled={pollingAll}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${pollingAll ? 'animate-spin' : ''}`} />
              Alle abrufen
            </button>
          )}
          {canWrite && (
            <button
              type="button"
              onClick={() => openCreateModal()}
              className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors flex items-center gap-2 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Postfach verbinden
            </button>
          )}
        </div>
      </div>

      {/* Assignment & Security Info Strip */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <UserCheck className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0 mt-0.5" />
          <div className="text-xs text-slate-600 dark:text-slate-300 space-y-0.5">
            <p className="font-medium text-slate-900 dark:text-slate-100">
              Automatische Benutzer-Zuordnung & OCR-Verarbeitung
            </p>
            <p>
              Jedes abgerufene Dokument aus Ihren Postfächern wird automatisch{' '}
              <span className="font-mono text-slate-900 dark:text-slate-100">@{currentUser.username}</span>{' '}
              als Eigentümer zugewiesen, über eine interne{' '}
              <span className="font-medium text-slate-800 dark:text-slate-200">
                Message-ID- &amp; Fingerabdruck-Merkliste
              </span>{' '}
              unabhängig von Gelesen-Status oder Ordner-Verschiebungen nur einmalig verarbeitet und durch die OCR-Pipeline
              {aiEnabled ? ' sowie KI-Kategorisierung & Kalender-Erkennung' : ''} geschleust.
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
      ) : accounts.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
          <div className="max-w-xl">
            <div className="flex items-center gap-2.5 text-slate-900 dark:text-slate-100 font-semibold text-sm">
              <Mail className="w-4 h-4 text-teal-700 dark:text-teal-400" />
              Noch kein E-Mail-Postfach verbunden
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 leading-relaxed">
              Wählen Sie Ihren E-Mail-Anbieter aus, um die IMAP-Verbindungsdaten direkt vorzubefüllen.
              Anhänge (PDF, Bilder, Textdateien) werden automatisch abgerufen und ausschließlich Ihrem Konto zugeordnet.
            </p>
          </div>

          {canWrite ? (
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
              Sie benötigen die Berechtigung „Dokumente hochladen & bearbeiten“, um ein E-Mail-Postfach einzurichten.
            </p>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          {accounts.map((acc) => {
            const isPolling = pollingId === acc.id;
            const statusColor =
              acc.last_poll_status === 'ok'
                ? 'text-emerald-700 dark:text-emerald-400'
                : acc.last_poll_status === 'error'
                  ? 'text-red-700 dark:text-red-400'
                  : 'text-slate-500 dark:text-slate-400';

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
                        {acc.email_address || acc.imap_username}
                      </p>
                    </div>

                    <div className="text-right shrink-0">
                      <p className="font-mono text-sm font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                        {acc.total_imported_docs}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">Dokumente</p>
                      {typeof acc.processed_messages_count === 'number' && acc.processed_messages_count > 0 && (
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
                        {acc.imap_host}:{acc.imap_port} ({acc.imap_security.toUpperCase()})
                      </span>
                    </div>
                    <div className="flex items-center gap-2 min-w-0">
                      <FolderOpen className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span className="truncate">
                        Ordner: <span className="font-mono text-[11px]">{acc.folder}</span>
                      </span>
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
                      {acc.attachment_only
                        ? acc.save_matching_email_as_pdf
                          ? 'Anhänge + Rechnungs-Mails als PDF'
                          : 'Nur Anhänge'
                        : 'Anhänge + alle E-Mails als PDF'}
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
                        ? 'Passwort nicht entschlüsselbar — neu eingeben'
                        : acc.has_password
                          ? acc.password_from_env
                            ? 'Passwort via ENV'
                            : acc.password_stored_in_db
                              ? 'Verschlüsselt in DB'
                              : 'Passwort aktiv'
                          : 'Passwort eingeben'}
                    </span>
                  </div>

                  {/* Filters Summary */}
                  {(acc.sender_filter || acc.subject_filter || (acc.attachment_only && acc.save_matching_email_as_pdf)) && (
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 space-y-0.5">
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
                      {acc.attachment_only && acc.save_matching_email_as_pdf && (
                        <p className="truncate">
                          E-Mail-als-PDF-Schlagwörter:{' '}
                          <span className="font-mono">
                            {acc.email_pdf_keywords || DEFAULT_EMAIL_PDF_KEYWORDS}
                          </span>
                        </p>
                      )}
                    </div>
                  )}

                  {/* Last Poll Status */}
                  <div className="text-xs border-t border-slate-100 dark:border-slate-800/80 pt-2.5 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className={`font-medium ${statusColor}`}>
                        {acc.last_poll_status === 'ok'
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
                    <span className="text-[11px] font-mono text-slate-400 shrink-0">
                      {formatDateTime(acc.last_polled_at)}
                    </span>
                  </div>

                  {/* Inline Quick Password Prompt if RAM password is missing */}
                  {quickPwAccountId === acc.id && (
                    <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-lg p-3 space-y-2">
                      <p className="text-xs text-amber-800 dark:text-amber-300">
                        Bitte IMAP-Passwort eingeben, um dieses Postfach jetzt abzurufen (wird AES-256-GCM verschlüsselt in der Datenbank gespeichert):
                      </p>
                      <div className="flex items-center gap-2">
                        <input
                          type="password"
                          value={quickPwValue}
                          onChange={(e) => setQuickPwValue(e.target.value)}
                          placeholder="IMAP-Passwort / App-Passwort"
                          className="flex-1 px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-800 rounded-md focus:outline-none focus:ring-2 focus:ring-teal-600/30"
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
                {canWrite && (
                  <div className="flex items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={() => void handlePollSingle(acc)}
                      disabled={isPolling}
                      className="px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isPolling ? 'animate-spin' : ''}`} />
                      {isPolling ? 'Rufe ab…' : 'Jetzt abrufen'}
                    </button>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handleToggleEnabled(acc)}
                        title={acc.enabled ? 'Automatischen Abruf pausieren' : 'Postfach aktivieren'}
                        className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                      >
                        {acc.enabled ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditModal(acc)}
                        title="Postfach bearbeiten"
                        className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>

                      {confirmDeleteId === acc.id ? (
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
                      )}
                    </div>
                  </div>
                )}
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
              Abruf- & Importprotokoll
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Zuletzt geprüfte E-Mails, übersprungene Duplikate und automatisch erzeugte Dokumente
            </p>
          </div>
          <span className="text-xs font-mono text-slate-400 tabular-nums">{logs.length} Einträge</span>
        </div>

        {logs.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
            Noch keine E-Mails abgerufen. Sobald ein Postfach geprüft wurde, erscheinen hier alle importierten Dokumente.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-950/40">
                  <th className="py-2.5 px-4 font-medium">Zeitpunkt</th>
                  <th className="py-2.5 px-4 font-medium">Postfach</th>
                  <th className="py-2.5 px-4 font-medium">Absender & Betreff</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium">Dokumente / Hinweis</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 text-xs">
                {logs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                    <td className="py-3 px-4 font-mono text-[11px] text-slate-500 whitespace-nowrap">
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
                  {form.id ? 'E-Mail-Postfach bearbeiten' : 'Neues E-Mail-Postfach verbinden (IMAP)'}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Dokumente aus diesem Postfach werden automatisch dem zugewiesenen Benutzerkonto zugeordnet.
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
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Bezeichnung *
                  </label>
                  <input
                    type="text"
                    required
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="z. B. Rechnungen Privat"
                    className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    E-Mail-Adresse
                  </label>
                  <input
                    type="email"
                    value={form.email_address}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        email_address: e.target.value,
                        imap_username: prev.imap_username || e.target.value,
                      }))
                    }
                    placeholder="name@beispiel.de"
                    className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                  />
                </div>

                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    IMAP-Server (Host) *
                  </label>
                  <input
                    type="text"
                    required
                    value={form.imap_host}
                    onChange={(e) => setForm({ ...form, imap_host: e.target.value })}
                    placeholder="imap.gmx.net"
                    className="w-full px-3 py-2 font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Port *
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      required
                      value={form.imap_port}
                      onChange={(e) => setForm({ ...form, imap_port: Number(e.target.value) || 993 })}
                      className="w-full px-3 py-2 font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Verschlüsselung
                    </label>
                    <select
                      value={form.imap_security}
                      onChange={(e) => {
                        const sec = e.target.value as ImapSecurityMode;
                        setForm((prev) => ({
                          ...prev,
                          imap_security: sec,
                          imap_port: sec === 'tls' ? 993 : 143,
                        }));
                      }}
                      className="w-full px-2.5 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                    >
                      <option value="tls">SSL / TLS (993)</option>
                      <option value="starttls">STARTTLS (143)</option>
                      <option value="none">Keine</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    IMAP-Benutzername *
                  </label>
                  <input
                    type="text"
                    required
                    value={form.imap_username}
                    onChange={(e) => setForm({ ...form, imap_username: e.target.value })}
                    placeholder="name@beispiel.de"
                    className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                  />
                </div>

                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    IMAP-Passwort / App-Passwort {form.id ? '(leer = unverändert)' : '*'}
                  </label>
                  <input
                    type="password"
                    required={!form.id}
                    value={form.password}
                    onChange={(e) => setForm({ ...form, password: e.target.value })}
                    placeholder={form.id ? 'Neues Passwort (optional)' : 'Passwort oder App-Passwort'}
                    className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                  />
                </div>
              </div>

              {/* Connection Test & Live Folder Discovery */}
              <div className="bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 space-y-2.5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <p className="font-medium text-slate-800 dark:text-slate-200">
                      IMAP-Verbindung prüfen & Ordner laden
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Testet Anmeldung & Verschlüsselung und liest Ihre verfügbaren IMAP-Ordner aus.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleTestConnection()}
                    disabled={testing || !form.imap_host || !form.imap_username}
                    className="px-3 py-1.5 text-xs font-medium text-teal-800 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-800 hover:bg-teal-100 dark:hover:bg-teal-900/50 rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${testing ? 'animate-spin' : ''}`} />
                    {testing ? 'Prüfe…' : 'Verbindung testen'}
                  </button>
                </div>

                {testResult && (
                  <div className="text-[11px] text-emerald-700 dark:text-emerald-400 flex items-center gap-2">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      Verbunden in {testResult.latencyMs} ms · {testResult.folders.length} Ordner gefunden ·{' '}
                      Ordner „{testResult.selectedFolder}“: {testResult.totalMessages} E-Mails ({testResult.unseenMessages} ungelesen)
                    </span>
                  </div>
                )}
              </div>

              {/* Folder, Polling & Ownership */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Überwachter IMAP-Ordner
                  </label>
                  {discoveredFolders.length > 0 ? (
                    <select
                      value={form.folder}
                      onChange={(e) => setForm({ ...form, folder: e.target.value })}
                      className="w-full px-3 py-2 font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                    >
                      {discoveredFolders.map((f) => (
                        <option key={f.path} value={f.path}>
                          {f.path}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={form.folder}
                      onChange={(e) => setForm({ ...form, folder: e.target.value })}
                      placeholder="INBOX"
                      className="w-full px-3 py-2 font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                    />
                  )}
                </div>

                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Automatischer Abruf
                  </label>
                  <select
                    value={form.auto_poll_minutes}
                    onChange={(e) => setForm({ ...form, auto_poll_minutes: Number(e.target.value) })}
                    className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                  >
                    {POLL_INTERVAL_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Aktion nach erfolgreichem Import
                  </label>
                  <select
                    value={form.post_action}
                    onChange={(e) => setForm({ ...form, post_action: e.target.value as MailPostAction })}
                    className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                  >
                    <option value="mark_read">Als gelesen markieren</option>
                    <option value="move_folder">In Zielordner verschieben</option>
                    <option value="none">E-Mail unverändert lassen</option>
                    <option value="delete">E-Mail vom Server löschen</option>
                  </select>
                </div>

                {form.post_action === 'move_folder' ? (
                  <div>
                    <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Zielordner *
                    </label>
                    <input
                      type="text"
                      required
                      value={form.move_to_folder}
                      onChange={(e) => setForm({ ...form, move_to_folder: e.target.value })}
                      placeholder="z. B. Archivium oder INBOX/Archiviert"
                      className="w-full px-3 py-2 font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Standard-Tag für importierte Dokumente
                    </label>
                    <select
                      value={form.default_tag_id ?? ''}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          default_tag_id: e.target.value ? Number(e.target.value) : null,
                        })
                      }
                      className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                    >
                      <option value="">Kein Standard-Tag</option>
                      {tags.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {form.post_action === 'move_folder' && (
                  <div>
                    <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Standard-Tag für importierte Dokumente
                    </label>
                    <select
                      value={form.default_tag_id ?? ''}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          default_tag_id: e.target.value ? Number(e.target.value) : null,
                        })
                      }
                      className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                    >
                      <option value="">Kein Standard-Tag</option>
                      {tags.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Automatische Dokument-Zuordnung (Eigentümer)
                  </label>
                  {canAssign ? (
                    <select
                      value={form.owner_id}
                      onChange={(e) => setForm({ ...form, owner_id: Number(e.target.value) })}
                      className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                    >
                      {users.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.display_name} (@{u.username})
                        </option>
                      ))}
                    </select>
                  ) : (
                    <div className="px-3 py-2 bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-700 dark:text-slate-300">
                      {currentUser.display_name} (@{currentUser.username})
                    </div>
                  )}
                </div>
              </div>

              {/* Optional Filters */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Absender-Filter (optional, kommagetrennt)
                  </label>
                  <input
                    type="text"
                    value={form.sender_filter}
                    onChange={(e) => setForm({ ...form, sender_filter: e.target.value })}
                    placeholder="z. B. rechnung@, @telekom.de"
                    className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Betreff-Filter (optional, kommagetrennt)
                  </label>
                  <input
                    type="text"
                    value={form.subject_filter}
                    onChange={(e) => setForm({ ...form, subject_filter: e.target.value })}
                    placeholder="z. B. Rechnung, Vertrag, Bescheid"
                    className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                  />
                </div>
              </div>

              {/* Behavior Checkboxes */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.only_unread}
                    onChange={(e) => setForm({ ...form, only_unread: e.target.checked })}
                    className="mt-0.5 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                  />
                  <span>
                    <span className="font-medium text-slate-800 dark:text-slate-200 block">
                      Nur ungelesene E-Mails abrufen
                    </span>
                    <span className="text-[11px] text-slate-500">
                      Empfohlen, um gezielt neue Eingänge zu erfassen.
                    </span>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.attachment_only}
                    onChange={(e) => setForm({ ...form, attachment_only: e.target.checked })}
                    className="mt-0.5 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                  />
                  <span>
                    <span className="font-medium text-slate-800 dark:text-slate-200 block">
                      Standardmäßig nur E-Mails mit Anhängen importieren
                    </span>
                    <span className="text-[11px] text-slate-500">
                      Deaktivieren, um jede E-Mail ohne Anhang als PDF zu archivieren.
                    </span>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.save_matching_email_as_pdf}
                    onChange={(e) =>
                      setForm({ ...form, save_matching_email_as_pdf: e.target.checked })
                    }
                    className="mt-0.5 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                  />
                  <span>
                    <span className="font-medium text-slate-800 dark:text-slate-200 block">
                      Rechnungs-E-Mails ohne PDF-Anhang als PDF sichern
                    </span>
                    <span className="text-[11px] text-slate-500">
                      Erkennt Schlagwörter (z. B. „Rechnung“) in Betreff oder Text und erstellt automatisch eine PDF.
                    </span>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.run_ai_pipeline}
                    onChange={(e) => setForm({ ...form, run_ai_pipeline: e.target.checked })}
                    className="mt-0.5 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                  />
                  <span>
                    <span className="font-medium text-slate-800 dark:text-slate-200 block">
                      KI-Analyse automatisch ausführen
                    </span>
                    <span className="text-[11px] text-slate-500">
                      {aiEnabled
                        ? 'Kategorisierung, Vektor-Suche & Kalender-Erkennung.'
                        : 'Wird aktiv, sobald eine KI-API konfiguriert ist.'}
                    </span>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.enabled}
                    onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
                    className="mt-0.5 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                  />
                  <span>
                    <span className="font-medium text-slate-800 dark:text-slate-200 block">
                      Postfach aktiviert
                    </span>
                    <span className="text-[11px] text-slate-500">
                      Nimmt am automatischen Hintergrundabruf teil.
                    </span>
                  </span>
                </label>
              </div>

              {form.save_matching_email_as_pdf && (
                <div className="bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-lg p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="font-medium text-slate-700 dark:text-slate-300">
                      Schlagwörter für E-Mail-als-PDF (Betreff oder Text, kommagetrennt)
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setForm({ ...form, email_pdf_keywords: DEFAULT_EMAIL_PDF_KEYWORDS })
                      }
                      className="text-[11px] text-teal-700 dark:text-teal-400 hover:underline cursor-pointer shrink-0"
                    >
                      Standard wiederherstellen
                    </button>
                  </div>
                  <input
                    type="text"
                    value={form.email_pdf_keywords}
                    onChange={(e) => setForm({ ...form, email_pdf_keywords: e.target.value })}
                    placeholder={DEFAULT_EMAIL_PDF_KEYWORDS}
                    className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                  />
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Hat eine E-Mail keinen PDF- oder Dokument-Anhang, aber eines dieser Wörter im Betreff oder Text, wird die gesamte E-Mail automatisch als durchsuchbare A4-PDF archiviert.
                  </p>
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
                  {saving ? 'Speichere…' : form.id ? 'Änderungen speichern' : 'Postfach speichern'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
