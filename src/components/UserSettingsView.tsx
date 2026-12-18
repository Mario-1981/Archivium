import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Eye,
  EyeOff,
  FileLock2,
  Fingerprint,
  KeyRound,
  Lock,
  Plus,
  ShieldCheck,
  Terminal,
  Trash2,
  Upload,
  User,
  X,
} from 'lucide-react';
import { apiRequest, formatDateTimeDe } from '../lib/api';
import {
  PERMISSION_LABELS,
  type ApiKeyRecord,
  type AuthUser,
  type PasskeyRecord,
  type UserPdfPasswordListResponse,
  type UserPdfPasswordRecord,
} from '../types';

interface UserSettingsViewProps {
  user: AuthUser;
  maxUploadMb?: number;
  onRefreshAll: () => void;
}

function base64UrlToUint8Array(base64url: string): Uint8Array {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const base64 = (base64url + pad).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function bufferToBase64Url(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let str = '';
  for (const b of bytes) str += String.fromCharCode(b);
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

type AccountTab = 'profile' | '2fa' | 'passkeys' | 'apikeys' | 'pdf_passwords';

export function UserSettingsView({
  user,
  maxUploadMb = 25,
  onRefreshAll,
}: UserSettingsViewProps) {
  const [tab, setTab] = useState<AccountTab>('profile');
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Profile state
  const [displayName, setDisplayName] = useState(user.display_name);
  const [email, setEmail] = useState(user.email || '');
  const [savingProfile, setSavingProfile] = useState(false);

  // Password change state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [revokeOtherSessions, setRevokeOtherSessions] = useState(true);
  const [savingPassword, setSavingPassword] = useState(false);

  // 2FA state
  const [totpSetup, setTotpSetup] = useState<{
    secret: string;
    otpauthUrl: string;
    qrDataUrl: string;
  } | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [disablePassword, setDisablePassword] = useState('');

  // Passkeys state
  const [passkeys, setPasskeys] = useState<PasskeyRecord[]>([]);
  const [deviceName, setDeviceName] = useState('Mein Arbeitsgerät');

  // API Keys state
  const [apiKeys, setApiKeys] = useState<ApiKeyRecord[]>([]);
  const [apiKeyName, setApiKeyName] = useState('');
  const [apiKeyExpiryDays, setApiKeyExpiryDays] = useState<string>('90');
  const [apiKeyRestrictScopes, setApiKeyRestrictScopes] = useState(false);
  const [apiKeyScopes, setApiKeyScopes] = useState<string[]>([]);
  const [creatingKey, setCreatingKey] = useState(false);
  const [newlyCreatedKey, setNewlyCreatedKey] = useState<{
    name: string;
    rawKey: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedSnippet, setCopiedSnippet] = useState<'url' | 'multipart' | 'binary' | 'json' | 'ping' | null>(null);
  const [confirmDeleteKeyId, setConfirmDeleteKeyId] = useState<number | null>(null);
  const [testingIngest, setTestingIngest] = useState(false);
  const [ingestTestResult, setIngestTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  // Per-user PDF password list state (max 10)
  const [pdfPasswords, setPdfPasswords] = useState<UserPdfPasswordRecord[]>([]);
  const [pdfMaxCount, setPdfMaxCount] = useState<number>(10);
  const [pdfKeyPersistent, setPdfKeyPersistent] = useState<boolean>(true);
  const [pdfKeySource, setPdfKeySource] = useState<'pdf_env' | 'storage_env' | 'ephemeral'>('pdf_env');
  const [newPdfLabel, setNewPdfLabel] = useState('');
  const [newPdfPassword, setNewPdfPassword] = useState('');
  const [showNewPdfPassword, setShowNewPdfPassword] = useState(false);
  const [savingPdfPassword, setSavingPdfPassword] = useState(false);
  const [deletingPdfId, setDeletingPdfId] = useState<number | null>(null);

  const canUploadViaApi =
    user.permissions.includes('documents.write') ||
    user.permissions.includes('documents.manage_all');
  const apiOrigin = typeof window !== 'undefined' ? window.location.origin : 'https://ihr-archivium.beispiel.de';
  const ingestUrl = `${apiOrigin}/api/v1/ingest`;
  const snippetApiKey = newlyCreatedKey ? newlyCreatedKey.rawKey : '<IHR_API_KEY>';
  const multipartSnippet = `curl -X POST "${ingestUrl}" \\\n  -H "X-API-Key: ${snippetApiKey}" \\\n  -F "file=@/pfad/zur/rechnung.pdf" \\\n  -F "title=Eingangsrechnung"`;
  const binarySnippet = `curl -X POST "${ingestUrl}?filename=rechnung.pdf" \\\n  -H "X-API-Key: ${snippetApiKey}" \\\n  -H "Content-Type: application/pdf" \\\n  --data-binary "@/pfad/zur/rechnung.pdf"`;
  const jsonSnippet = `curl -X POST "${ingestUrl}" \\\n  -H "X-API-Key: ${snippetApiKey}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"title":"Notiz per API","filename":"notiz.pdf","mimeType":"application/pdf","fileBase64":"<BASE64_INHALT>"}'`;
  const pingSnippet = `curl "${apiOrigin}/api/v1/ingest/ping" \\\n  -H "X-API-Key: ${snippetApiKey}"`;

  useEffect(() => {
    setDisplayName(user.display_name);
    setEmail(user.email || '');
  }, [user.display_name, user.email]);

  const loadPersonalSecurity = useCallback(async () => {
    try {
      const [pkRes, akRes, pdfRes] = await Promise.all([
        apiRequest<{ passkeys: PasskeyRecord[] }>('/api/v1/auth/passkeys'),
        apiRequest<{ apiKeys: ApiKeyRecord[] }>('/api/v1/auth/api-keys'),
        apiRequest<UserPdfPasswordListResponse>('/api/v1/auth/pdf-passwords'),
      ]);
      setPasskeys(pkRes.passkeys);
      setApiKeys(akRes.apiKeys);
      setPdfPasswords(pdfRes.passwords);
      setPdfMaxCount(pdfRes.maxCount || 10);
      setPdfKeyPersistent(pdfRes.keyPersistent);
      setPdfKeySource(pdfRes.keySource);
    } catch {
      // ignore transient load error
    }
  }, []);

  useEffect(() => {
    void loadPersonalSecurity();
  }, [loadPersonalSecurity]);

  useEffect(() => {
    const onPullRefresh = () => {
      void loadPersonalSecurity();
    };
    window.addEventListener('archivium:pull-refresh', onPullRefresh);
    return () => window.removeEventListener('archivium:pull-refresh', onPullRefresh);
  }, [loadPersonalSecurity]);

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    setSavingProfile(true);
    try {
      await apiRequest('/api/v1/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          displayName: displayName.trim(),
          email: email.trim() || null,
        }),
      });
      setFeedback('Profil erfolgreich aktualisiert.');
      onRefreshAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Profil konnte nicht gespeichert werden.');
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);

    if (newPassword.length < 8) {
      setError('Das neue Passwort muss mindestens 8 Zeichen lang sein.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Das neue Passwort und die Bestätigung stimmen nicht überein.');
      return;
    }

    setSavingPassword(true);
    try {
      await apiRequest('/api/v1/auth/password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword,
          newPassword,
          revokeOtherSessions,
        }),
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setFeedback(
        revokeOtherSessions
          ? 'Passwort erfolgreich geändert. Alle anderen aktiven Sitzungen wurden abgemeldet.'
          : 'Passwort erfolgreich geändert.'
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Passwort konnte nicht geändert werden.');
    } finally {
      setSavingPassword(false);
    }
  }

  async function start2faSetup() {
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ secret: string; otpauthUrl: string; qrDataUrl: string }>(
        '/api/v1/auth/2fa/setup',
        { method: 'POST' }
      );
      setTotpSetup(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '2FA-Setup fehlgeschlagen.');
    }
  }

  async function confirm2faEnable(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ enabled: boolean; recoveryCodes: string[] }>(
        '/api/v1/auth/2fa/enable',
        {
          method: 'POST',
          body: JSON.stringify({ code: totpCode.trim() }),
        }
      );
      setRecoveryCodes(res.recoveryCodes);
      setTotpSetup(null);
      setTotpCode('');
      setFeedback('2FA (TOTP) wurde erfolgreich aktiviert. Bitte sichern Sie Ihre Wiederherstellungscodes.');
      onRefreshAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '2FA-Aktivierung fehlgeschlagen.');
    }
  }

  async function disable2fa(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      await apiRequest('/api/v1/auth/2fa/disable', {
        method: 'POST',
        body: JSON.stringify({ password: disablePassword }),
      });
      setDisablePassword('');
      setRecoveryCodes([]);
      setFeedback('2FA wurde deaktiviert.');
      onRefreshAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '2FA konnte nicht deaktiviert werden.');
    }
  }

  async function registerPasskey() {
    setError(null);
    setFeedback(null);
    try {
      if (!window.PublicKeyCredential) {
        throw new Error('Dieser Browser unterstützt keine WebAuthn-Passkeys.');
      }
      const opts = await apiRequest<{
        challenge: string;
        rp: { name: string };
        user: { id: string; name: string; displayName: string };
      }>('/api/v1/auth/passkeys/register/options', { method: 'POST' });

      const cred = (await navigator.credentials.create({
        publicKey: {
          challenge: base64UrlToUint8Array(opts.challenge) as BufferSource,
          rp: { name: opts.rp.name },
          user: {
            id: base64UrlToUint8Array(opts.user.id) as BufferSource,
            name: opts.user.name,
            displayName: opts.user.displayName,
          },
          pubKeyCredParams: [
            { type: 'public-key', alg: -7 },
            { type: 'public-key', alg: -257 },
          ],
          authenticatorSelection: {
            residentKey: 'preferred',
            userVerification: 'preferred',
          },
          timeout: 60000,
        },
      })) as PublicKeyCredential | null;

      if (!cred) {
        throw new Error('Passkey-Registrierung abgebrochen.');
      }

      const response = cred.response as AuthenticatorAttestationResponse;
      const publicKeyBuf =
        typeof response.getPublicKey === 'function' ? response.getPublicKey() : null;
      const publicKey = publicKeyBuf
        ? bufferToBase64Url(publicKeyBuf)
        : bufferToBase64Url(response.attestationObject);

      const res = await apiRequest<{ passkeys: PasskeyRecord[] }>(
        '/api/v1/auth/passkeys/register/verify',
        {
          method: 'POST',
          body: JSON.stringify({
            challenge: opts.challenge,
            credentialId: cred.id,
            publicKey,
            deviceName: deviceName.trim() || 'Passkey',
            transports: typeof response.getTransports === 'function' ? response.getTransports() : [],
          }),
        }
      );

      setPasskeys(res.passkeys);
      setFeedback('Passkey erfolgreich registriert.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Passkey-Registrierung fehlgeschlagen.');
    }
  }

  async function deletePasskey(id: number) {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/v1/auth/passkeys/${id}`, { method: 'DELETE' });
      setPasskeys((prev) => prev.filter((p) => p.id !== id));
      setFeedback('Passkey entfernt.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Passkey konnte nicht entfernt werden.');
    }
  }

  async function handleCreateApiKey(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    setCreatingKey(true);
    try {
      const expiresInDays = apiKeyExpiryDays === 'never' ? null : Number(apiKeyExpiryDays);
      const res = await apiRequest<{ apiKey: ApiKeyRecord; rawKey: string }>(
        '/api/v1/auth/api-keys',
        {
          method: 'POST',
          body: JSON.stringify({
            name: apiKeyName.trim(),
            expiresInDays,
            scopes: apiKeyRestrictScopes ? apiKeyScopes : [],
          }),
        }
      );
      setApiKeys((prev) => [res.apiKey, ...prev]);
      setNewlyCreatedKey({ name: res.apiKey.name, rawKey: res.rawKey });
      setCopiedKey(false);
      setApiKeyName('');
      setApiKeyRestrictScopes(false);
      setApiKeyScopes([]);
      setFeedback(`API-Key „${res.apiKey.name}“ wurde erstellt.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'API-Key konnte nicht erstellt werden.');
    } finally {
      setCreatingKey(false);
    }
  }

  async function handleDeleteApiKey(id: number) {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/v1/auth/api-keys/${id}`, { method: 'DELETE' });
      setApiKeys((prev) => prev.filter((k) => k.id !== id));
      setConfirmDeleteKeyId(null);
      setFeedback('API-Key wurde widerrufen und gelöscht.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'API-Key konnte nicht widerrufen werden.');
    }
  }

  async function copyRawKey() {
    if (!newlyCreatedKey) return;
    try {
      await navigator.clipboard.writeText(newlyCreatedKey.rawKey);
      setCopiedKey(true);
      setTimeout(() => setCopiedKey(false), 2500);
    } catch {
      // ignore clipboard error
    }
  }

  function toggleScope(perm: string) {
    setApiKeyScopes((prev) =>
      prev.includes(perm) ? prev.filter((p) => p !== perm) : [...prev, perm]
    );
  }

  function applyUploadKeyPreset() {
    setApiKeyName('HTTPS Dokumenten-Upload');
    setApiKeyExpiryDays('365');
    // Least privilege: only grant documents.write so the key can send documents into this user's archive
    const writeScope = user.permissions.includes('documents.write')
      ? ['documents.write']
      : user.permissions.includes('documents.manage_all')
        ? ['documents.manage_all']
        : [];
    if (writeScope.length > 0) {
      setApiKeyRestrictScopes(true);
      setApiKeyScopes(writeScope);
    } else {
      setApiKeyRestrictScopes(false);
      setApiKeyScopes([]);
    }
  }

  async function copyUploadSnippet(kind: 'url' | 'multipart' | 'binary' | 'json' | 'ping') {
    const map: Record<typeof kind, string> = {
      url: ingestUrl,
      multipart: multipartSnippet,
      binary: binarySnippet,
      json: jsonSnippet,
      ping: pingSnippet,
    };
    try {
      await navigator.clipboard.writeText(map[kind]);
      setCopiedSnippet(kind);
      setTimeout(() => setCopiedSnippet(null), 2200);
    } catch {
      // ignore clipboard error
    }
  }

  async function handlePingIngestApi() {
    setTestingIngest(true);
    setIngestTestResult(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        endpoint: string;
        canUpload: boolean;
        maxUploadMb: number;
        user: { id: number; username: string; displayName: string };
      }>('/api/v1/ingest/ping', {
        headers: newlyCreatedKey ? { 'X-API-Key': newlyCreatedKey.rawKey } : undefined,
      });
      setIngestTestResult({
        ok: true,
        message: `HTTPS-API erreichbar (${res.endpoint}) · Authentifiziert als @${res.user.username} (${res.user.displayName}) · Upload ${res.canUpload ? 'aktiv' : 'gesperrt'} (max. ${res.maxUploadMb} MB).`,
      });
    } catch (err: unknown) {
      setIngestTestResult({
        ok: false,
        message: err instanceof Error ? err.message : 'Verbindungstest fehlgeschlagen.',
      });
    } finally {
      setTestingIngest(false);
    }
  }

  async function handleTestFileIngest(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setTestingIngest(true);
    setIngestTestResult(null);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await apiRequest<{
        ok: boolean;
        asn: string;
        title: string;
        owner: { username: string; displayName: string };
      }>('/api/v1/ingest', {
        method: 'POST',
        headers: newlyCreatedKey ? { 'X-API-Key': newlyCreatedKey.rawKey } : undefined,
        body: form,
      });
      setIngestTestResult({
        ok: true,
        message: `Test-Upload erfolgreich: „${res.title}“ (${res.asn}) wurde @${res.owner.username} zugeteilt und in die OCR-Pipeline eingereiht.`,
      });
      onRefreshAll();
    } catch (err: unknown) {
      setIngestTestResult({
        ok: false,
        message: err instanceof Error ? err.message : 'Test-Upload fehlgeschlagen.',
      });
    } finally {
      setTestingIngest(false);
    }
  }

  async function handleAddPdfPassword(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    if (!newPdfPassword) {
      setError('Bitte geben Sie ein PDF-Passwort ein.');
      return;
    }
    setSavingPdfPassword(true);
    try {
      const res = await apiRequest<UserPdfPasswordListResponse>('/api/v1/auth/pdf-passwords', {
        method: 'POST',
        body: JSON.stringify({
          label: newPdfLabel.trim(),
          password: newPdfPassword,
        }),
      });
      setPdfPasswords(res.passwords);
      setPdfMaxCount(res.maxCount || 10);
      setPdfKeyPersistent(res.keyPersistent);
      setPdfKeySource(res.keySource);
      setNewPdfLabel('');
      setNewPdfPassword('');
      setShowNewPdfPassword(false);
      setFeedback(
        'PDF-Passwort verschlüsselt gespeichert. Eigene passwortgeschützte PDFs werden ab sofort automatisch damit entsperrt.'
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'PDF-Passwort konnte nicht gespeichert werden.');
    } finally {
      setSavingPdfPassword(false);
    }
  }

  async function handleDeletePdfPassword(id: number) {
    setError(null);
    setFeedback(null);
    setDeletingPdfId(id);
    try {
      const res = await apiRequest<UserPdfPasswordListResponse>(`/api/v1/auth/pdf-passwords/${id}`, {
        method: 'DELETE',
      });
      setPdfPasswords(res.passwords);
      setPdfMaxCount(res.maxCount || 10);
      setFeedback('PDF-Passwort aus Ihrer persönlichen Liste entfernt.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Eintrag konnte nicht entfernt werden.');
    } finally {
      setDeletingPdfId(null);
    }
  }

  return (
    <div className="space-y-6 max-w-5xl">
      <div>
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
          Benutzereinstellungen
        </h2>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
          Verwalten Sie Ihr persönliches Profil, Ihr Passwort, Zwei-Faktor-Authentifizierung, Passkeys, persönliche API-Keys sowie Ihre PDF-Passwortliste.
        </p>
      </div>

      {/* Section Tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg w-fit">
        {(
          [
            ['profile', 'Profil & Passwort', User],
            ['2fa', '2FA (Authenticator)', ShieldCheck],
            ['passkeys', 'Passkeys', Fingerprint],
            ['apikeys', 'HTTPS-Upload & API', KeyRound],
            ['pdf_passwords', `PDF-Passwörter (${pdfPasswords.length}/${pdfMaxCount})`, FileLock2],
          ] as const
        ).map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            onClick={() => {
              setTab(key);
              setError(null);
              setFeedback(null);
            }}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap flex items-center gap-1.5 cursor-pointer ${
              tab === key
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            {label}
          </button>
        ))}
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            {error}
          </span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {feedback && (
        <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <Check className="w-4 h-4 shrink-0" />
            {feedback}
          </span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* TAB 1: Profile & Password */}
      {tab === 'profile' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
          {/* Profile Card */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <User className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                Mein Konto
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Anmeldekonto: <span className="font-mono text-slate-800 dark:text-slate-200">@{user.username}</span>
                {user.group_names && user.group_names.length > 0
                  ? ` · Gruppen: ${user.group_names.join(', ')}`
                  : ''}
              </p>
            </div>

            <form onSubmit={handleSaveProfile} className="space-y-3.5 text-xs">
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Anzeigename
                </label>
                <input
                  type="text"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  E-Mail-Adresse (optional)
                </label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@beispiel.de"
                  className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                />
              </div>

              <button
                type="submit"
                disabled={savingProfile}
                className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
              >
                {savingProfile ? 'Speichere…' : 'Profil speichern'}
              </button>
            </form>

            {/* Effective Permissions Overview */}
            <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Meine aktiven Berechtigungen ({user.permissions.length})
              </p>
              {user.permissions.length === 0 ? (
                <p className="text-xs text-slate-500">
                  Diesem Konto sind aktuell keine Funktionsberechtigungen zugewiesen.
                </p>
              ) : (
                <ul className="space-y-1 text-xs text-slate-600 dark:text-slate-300">
                  {user.permissions.map((perm) => (
                    <li key={perm} className="flex items-center justify-between gap-2">
                      <span>{PERMISSION_LABELS[perm] || perm}</span>
                      <span className="font-mono text-[11px] text-slate-400">{perm}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* Password Change Card */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Lock className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                Passwort ändern
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Verwenden Sie ein sicheres Passwort mit mindestens 8 Zeichen.
              </p>
            </div>

            <form onSubmit={handleChangePassword} className="space-y-3.5 text-xs">
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Aktuelles Passwort *
                </label>
                <input
                  type="password"
                  required
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Neues Passwort *
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Mindestens 8 Zeichen"
                  className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Neues Passwort bestätigen *
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Passwort wiederholen"
                  className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                />
              </div>

              <label className="flex items-start gap-2.5 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={revokeOtherSessions}
                  onChange={(e) => setRevokeOtherSessions(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                />
                <span className="text-slate-600 dark:text-slate-300">
                  Alle anderen angemeldeten Sitzungen automatisch abmelden
                </span>
              </label>

              <button
                type="submit"
                disabled={savingPassword}
                className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
              >
                {savingPassword ? 'Speichere…' : 'Passwort aktualisieren'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* TAB 2: 2FA (TOTP) */}
      {tab === '2fa' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 max-w-2xl space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                Zwei-Faktor-Authentifizierung (TOTP)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                RFC-6238-kompatibel mit Google Authenticator, 1Password, Bitwarden und Aegis.
              </p>
            </div>
            <span
              className={`text-xs font-semibold shrink-0 ${
                user.totp_enabled
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-slate-500'
              }`}
            >
              {user.totp_enabled ? 'Aktiv' : 'Deaktiviert'}
            </span>
          </div>

          {!user.totp_enabled && !totpSetup && (
            <button
              type="button"
              onClick={() => void start2faSetup()}
              className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors cursor-pointer"
            >
              2FA jetzt einrichten
            </button>
          )}

          {totpSetup && (
            <form onSubmit={confirm2faEnable} className="space-y-4">
              <div className="flex flex-col sm:flex-row gap-4 items-center p-4 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                <img
                  src={totpSetup.qrDataUrl}
                  alt="2FA QR-Code"
                  className="w-40 h-40 rounded-md bg-white p-1.5 border border-slate-200"
                />
                <div className="space-y-2 text-xs min-w-0">
                  <p className="font-medium text-slate-800 dark:text-slate-200">
                    1. QR-Code mit Ihrer Authenticator-App scannen
                  </p>
                  <p className="text-slate-500 dark:text-slate-400">
                    Alternativ den geheimen Schlüssel manuell eintragen:
                  </p>
                  <code className="block font-mono text-[11px] px-2.5 py-1.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 break-all">
                    {totpSetup.secret}
                  </code>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  inputMode="numeric"
                  required
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  placeholder="6-stelliger Bestätigungscode"
                  className="w-56 px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                />
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg cursor-pointer"
                >
                  Aktivieren
                </button>
                <button
                  type="button"
                  onClick={() => setTotpSetup(null)}
                  className="px-3 py-2 text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                >
                  Abbrechen
                </button>
              </div>
            </form>
          )}

          {recoveryCodes.length > 0 && (
            <div className="p-4 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 space-y-2">
              <p className="text-xs font-semibold text-amber-900 dark:text-amber-300">
                Wiederherstellungscodes (einmalig angezeigt — sicher aufbewahren)
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-xs text-amber-900 dark:text-amber-200">
                {recoveryCodes.map((c) => (
                  <span
                    key={c}
                    className="px-2 py-1 rounded bg-white/80 dark:bg-slate-900/60 border border-amber-200/70 dark:border-amber-800 text-center"
                  >
                    {c}
                  </span>
                ))}
              </div>
            </div>
          )}

          {user.totp_enabled && (
            <form
              onSubmit={disable2fa}
              className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3"
            >
              <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
                2FA deaktivieren (aktuelles Passwort zur Bestätigung erforderlich)
              </p>
              <div className="flex items-center gap-2">
                <input
                  type="password"
                  required
                  value={disablePassword}
                  onChange={(e) => setDisablePassword(e.target.value)}
                  placeholder="Aktuelles Passwort"
                  className="w-60 px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600/30"
                />
                <button
                  type="submit"
                  className="px-3.5 py-2 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg cursor-pointer"
                >
                  2FA deaktivieren
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* TAB 3: Passkeys */}
      {tab === 'passkeys' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 max-w-2xl space-y-5">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Fingerprint className="w-4 h-4 text-teal-700 dark:text-teal-400" />
              Passkeys (WebAuthn / FIDO2)
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Passwortlose Anmeldung per Touch ID, Face ID, Windows Hello oder YubiKey.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={deviceName}
              onChange={(e) => setDeviceName(e.target.value)}
              placeholder="Gerätename (z. B. MacBook Pro)"
              className="flex-1 px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
            />
            <button
              type="button"
              onClick={() => void registerPasskey()}
              className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              Passkey registrieren
            </button>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800 border-t border-slate-100 dark:border-slate-800">
            {passkeys.length === 0 ? (
              <p className="py-5 text-xs text-slate-500">
                Noch keine Passkeys für dieses Konto hinterlegt.
              </p>
            ) : (
              passkeys.map((pk) => (
                <div key={pk.id} className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {pk.device_name}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      Erstellt: {formatDateTimeDe(pk.created_at)}
                      {pk.last_used_at ? ` · Zuletzt genutzt: ${formatDateTimeDe(pk.last_used_at)}` : ''}
                      {` · Anmeldungen: ${pk.sign_count}`}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void deletePasskey(pk.id)}
                    className="p-1.5 text-slate-400 hover:text-red-700 dark:hover:text-red-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                    title="Passkey entfernen"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* TAB 4: Personal API Keys */}
      {tab === 'apikeys' && (
        <div className="space-y-6">
          {/* Newly generated key one-time banner */}
          {newlyCreatedKey && (
            <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 rounded-xl p-5 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold text-amber-900 dark:text-amber-300">
                    Neuer API-Key „{newlyCreatedKey.name}“ erstellt — jetzt kopieren!
                  </p>
                  <p className="text-[11px] text-amber-800/90 dark:text-amber-300/80 mt-0.5">
                    Aus Sicherheitsgründen wird dieser Schlüssel nur einmalig im Klartext angezeigt und auf dem Server ausschließlich als kryptografischer Hash gespeichert.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setNewlyCreatedKey(null)}
                  className="text-amber-700 dark:text-amber-400 hover:opacity-80 cursor-pointer"
                  aria-label="Hinweis schließen"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <code className="flex-1 px-3 py-2 rounded-lg bg-white dark:bg-slate-950 border border-amber-200 dark:border-amber-800 font-mono text-xs text-slate-900 dark:text-slate-100 break-all">
                  {newlyCreatedKey.rawKey}
                </code>
                <button
                  type="button"
                  onClick={() => void copyRawKey()}
                  className="px-3.5 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
                >
                  {copiedKey ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedKey ? 'Kopiert' : 'Kopieren'}
                </button>
              </div>

              <p className="text-[11px] font-mono text-amber-900/80 dark:text-amber-200/80 break-all">
                Verwendung: Authorization: Bearer {newlyCreatedKey.rawKey} &nbsp;oder&nbsp; X-API-Key: {newlyCreatedKey.rawKey}
              </p>
            </div>
          )}

          {/* Create API Key Form */}
          <form
            onSubmit={handleCreateApiKey}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4 text-xs"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                  Neuen persönlichen API-Key erstellen
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Für Scanner-Skripte, Automatisierungen oder REST-API-Clients. Über den Key hochgeladene Dokumente werden automatisch Ihrem Benutzerkonto (@{user.username}) zugeordnet.
                </p>
              </div>
              {canUploadViaApi && (
                <button
                  type="button"
                  onClick={applyUploadKeyPreset}
                  className="px-3 py-1.5 text-xs font-medium text-teal-800 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-800 hover:bg-teal-100 dark:hover:bg-teal-900/50 rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer shrink-0"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Upload-Key vorbelegen (nur Senden)
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Bezeichnung *
                </label>
                <input
                  type="text"
                  required
                  value={apiKeyName}
                  onChange={(e) => setApiKeyName(e.target.value)}
                  placeholder="z. B. Dokumentenscanner Büro"
                  className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Gültigkeitsdauer
                </label>
                <select
                  value={apiKeyExpiryDays}
                  onChange={(e) => setApiKeyExpiryDays(e.target.value)}
                  className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600/30"
                >
                  <option value="30">30 Tage</option>
                  <option value="90">90 Tage (empfohlen)</option>
                  <option value="365">1 Jahr</option>
                  <option value="never">Unbegrenzt</option>
                </select>
              </div>
            </div>

            {user.permissions.length > 0 && (
              <div className="space-y-2.5 pt-1">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={apiKeyRestrictScopes}
                    onChange={(e) => setApiKeyRestrictScopes(e.target.checked)}
                    className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                  />
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    Berechtigungen dieses API-Keys auf bestimmte Rechte einschränken
                  </span>
                </label>

                {apiKeyRestrictScopes && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-3.5 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
                    {user.permissions.map((perm) => (
                      <label key={perm} className="flex items-start gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={apiKeyScopes.includes(perm)}
                          onChange={() => toggleScope(perm)}
                          className="mt-0.5 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                        />
                        <span>
                          <span className="text-slate-800 dark:text-slate-200 block">
                            {PERMISSION_LABELS[perm] || perm}
                          </span>
                          <span className="font-mono text-[10px] text-slate-400">{perm}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={creatingKey || (apiKeyRestrictScopes && apiKeyScopes.length === 0)}
              className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              {creatingKey ? 'Erstelle…' : 'API-Key generieren'}
            </button>
          </form>

          {/* Existing API Keys Table */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Aktive API-Keys
              </h3>
              <span className="font-mono text-xs text-slate-400 tabular-nums">
                {apiKeys.length} Schlüssel
              </span>
            </div>

            {apiKeys.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Sie haben noch keine persönlichen API-Keys erstellt.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500 bg-slate-50/70 dark:bg-slate-950/40">
                      <th className="py-2.5 px-4 font-medium">Name & Präfix</th>
                      <th className="py-2.5 px-4 font-medium">Berechtigungen</th>
                      <th className="py-2.5 px-4 font-medium">Ablauf</th>
                      <th className="py-2.5 px-4 font-medium">Zuletzt genutzt</th>
                      <th className="py-2.5 px-4 font-medium text-right">Aktion</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {apiKeys.map((k) => {
                      const isExpired =
                        k.expires_at ? new Date(k.expires_at).getTime() < Date.now() : false;
                      return (
                        <tr key={k.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                          <td className="py-3 px-4">
                            <p className="font-medium text-slate-900 dark:text-slate-100">
                              {k.name}
                            </p>
                            <p className="font-mono text-[11px] text-slate-500">
                              {k.key_prefix}••••••••
                            </p>
                          </td>
                          <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                            {k.scopes.length === 0 ? (
                              <span>Alle Konto-Rechte</span>
                            ) : (
                              <span className="font-mono text-[11px]">
                                {k.scopes.join(', ')}
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            {!k.expires_at ? (
                              <span className="text-slate-500">Unbegrenzt</span>
                            ) : (
                              <span
                                className={
                                  isExpired
                                    ? 'text-red-700 dark:text-red-400 font-medium'
                                    : 'text-slate-600 dark:text-slate-300'
                                }
                              >
                                {isExpired ? 'Abgelaufen · ' : ''}
                                {formatDateTimeDe(k.expires_at)}
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-slate-500 whitespace-nowrap">
                            {k.last_used_at ? formatDateTimeDe(k.last_used_at) : 'Noch nie'}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            {confirmDeleteKeyId === k.id ? (
                              <span className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteApiKey(k.id)}
                                  className="px-2 py-1 text-[11px] font-medium text-white bg-red-600 hover:bg-red-700 rounded cursor-pointer"
                                >
                                  Widerrufen
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteKeyId(null)}
                                  className="px-2 py-1 text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                                >
                                  Nein
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteKeyId(k.id)}
                                className="p-1.5 text-slate-400 hover:text-red-700 dark:hover:text-red-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                                title="API-Key widerrufen"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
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

          {/* Simple HTTPS Document Ingest API Documentation & Tester */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4 text-xs">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Terminal className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                  Einfache HTTPS-Upload-API (automatisch @{user.username} zugeteilt)
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Senden Sie PDFs, Scans oder Bilder per einfachem HTTPS-POST/PUT an Ihren Archivium-Endpunkt (z. B. über curl, Apple Kurzbefehle, Scanner, Home Assistant oder n8n). Jedes gesendete Dokument wird anhand Ihres persönlichen API-Keys automatisch Ihrem Konto (<strong>@{user.username}</strong>) als Eigentümer zugeteilt.
                </p>
              </div>
              <span
                className={`text-xs font-medium shrink-0 ${
                  canUploadViaApi
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-amber-700 dark:text-amber-400'
                }`}
              >
                {canUploadViaApi ? 'Upload-Recht aktiv' : 'Schreibrecht erforderlich'}
              </span>
            </div>

            {!canUploadViaApi && (
              <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-300">
                Ihrem Konto fehlt aktuell das Recht „Dokumente hochladen &amp; bearbeiten“ (
                <span className="font-mono">documents.write</span>). Ein Administrator muss dieses Recht Ihrem Konto oder einer Ihrer Gruppen zuweisen, bevor HTTPS-Uploads angenommen werden.
              </div>
            )}

            {/* Endpoint URL & Live Test Bar */}
            <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                <div className="flex-1 min-w-0">
                  <span className="block text-[10px] uppercase tracking-wider font-semibold text-slate-500 dark:text-slate-400 mb-0.5">
                    HTTPS-Endpunkt (POST oder PUT)
                  </span>
                  <code className="block font-mono text-xs text-slate-900 dark:text-slate-100 break-all">
                    {ingestUrl}
                  </code>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void copyUploadSnippet('url')}
                    className="px-2.5 py-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md flex items-center gap-1 cursor-pointer"
                  >
                    {copiedSnippet === 'url' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    {copiedSnippet === 'url' ? 'URL kopiert' : 'URL kopieren'}
                  </button>
                  <button
                    type="button"
                    disabled={testingIngest}
                    onClick={() => void handlePingIngestApi()}
                    className="px-2.5 py-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md cursor-pointer disabled:opacity-50"
                  >
                    {testingIngest ? 'Prüfe…' : 'Verbindung testen'}
                  </button>
                  {canUploadViaApi && (
                    <label className="px-2.5 py-1.5 text-[11px] font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md flex items-center gap-1 cursor-pointer">
                      <input
                        type="file"
                        accept=".pdf,.odt,.ods,.odp,.docx,.xlsx,.pptx,.doc,.xls,.ppt,.rtf,.png,.jpg,.jpeg,.webp,.txt,.md,.csv,application/pdf,image/*"
                        disabled={testingIngest}
                        onChange={(e) => void handleTestFileIngest(e)}
                        className="hidden"
                      />
                      <Upload className="w-3.5 h-3.5" />
                      Test-Datei senden
                    </label>
                  )}
                </div>
              </div>

              {ingestTestResult && (
                <div
                  className={`p-2.5 rounded-md text-xs border ${
                    ingestTestResult.ok
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
                      : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900 text-red-800 dark:text-red-300'
                  }`}
                >
                  {ingestTestResult.message}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    1. Einfacher Datei-Upload (Multipart)
                  </span>
                  <button
                    type="button"
                    onClick={() => void copyUploadSnippet('multipart')}
                    className="px-2.5 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-md flex items-center gap-1 cursor-pointer"
                  >
                    {copiedSnippet === 'multipart' ? (
                      <Check className="w-3 h-3 text-emerald-600" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    {copiedSnippet === 'multipart' ? 'Kopiert' : 'Kopieren'}
                  </button>
                </div>
                <pre className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-mono text-[11px] leading-relaxed text-slate-800 dark:text-slate-200 overflow-x-auto">
                  {multipartSnippet}
                </pre>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    2. Direkter Binär-Upload (Kurzbefehle, Scanner, n8n)
                  </span>
                  <button
                    type="button"
                    onClick={() => void copyUploadSnippet('binary')}
                    className="px-2.5 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-md flex items-center gap-1 cursor-pointer"
                  >
                    {copiedSnippet === 'binary' ? (
                      <Check className="w-3 h-3 text-emerald-600" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    {copiedSnippet === 'binary' ? 'Kopiert' : 'Kopieren'}
                  </button>
                </div>
                <pre className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-mono text-[11px] leading-relaxed text-slate-800 dark:text-slate-200 overflow-x-auto">
                  {binarySnippet}
                </pre>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    3. JSON-Upload (Base64 oder textContent)
                  </span>
                  <button
                    type="button"
                    onClick={() => void copyUploadSnippet('json')}
                    className="px-2.5 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-md flex items-center gap-1 cursor-pointer"
                  >
                    {copiedSnippet === 'json' ? (
                      <Check className="w-3 h-3 text-emerald-600" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    {copiedSnippet === 'json' ? 'Kopiert' : 'Kopieren'}
                  </button>
                </div>
                <pre className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-mono text-[11px] leading-relaxed text-slate-800 dark:text-slate-200 overflow-x-auto">
                  {jsonSnippet}
                </pre>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    4. API-Key &amp; Benutzerzuordnung prüfen (Ping)
                  </span>
                  <button
                    type="button"
                    onClick={() => void copyUploadSnippet('ping')}
                    className="px-2.5 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-md flex items-center gap-1 cursor-pointer"
                  >
                    {copiedSnippet === 'ping' ? (
                      <Check className="w-3 h-3 text-emerald-600" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    {copiedSnippet === 'ping' ? 'Kopiert' : 'Kopieren'}
                  </button>
                </div>
                <pre className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-mono text-[11px] leading-relaxed text-slate-800 dark:text-slate-200 overflow-x-auto">
                  {pingSnippet}
                </pre>
              </div>
            </div>

            <div className="text-[11px] text-slate-500 dark:text-slate-400 space-y-1 pt-2 border-t border-slate-100 dark:border-slate-800">
              <p>
                <span className="font-medium text-slate-700 dark:text-slate-300">Authentifizierung:</span>{' '}
                Header <code className="font-mono">X-API-Key: arc_...</code>,{' '}
                <code className="font-mono">Authorization: Bearer arc_...</code> oder{' '}
                <code className="font-mono">Authorization: Token arc_...</code> (niemals als URL-Parameter).
              </p>
              <p>
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  Optionale Felder / Header / Query:
                </span>{' '}
                <code className="font-mono">filename</code> (<code className="font-mono">X-Filename</code>),{' '}
                <code className="font-mono">title</code> (<code className="font-mono">X-Document-Title</code>),{' '}
                <code className="font-mono">documentDate</code> (JJJJ-MM-TT),{' '}
                <code className="font-mono">pdfPassword</code> (<code className="font-mono">X-Pdf-Password</code>, einmalig),{' '}
                <code className="font-mono">runAi</code> (true/false) · Max. {maxUploadMb} MB; Eigentümer ist auf{' '}
                <code className="font-mono">/api/v1/ingest</code> immer fest der Inhaber des API-Keys.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: Personal PDF Password List (max 10 per user) */}
      {tab === 'pdf_passwords' && (
        <div className="space-y-6">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <FileLock2 className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                  Persönliche PDF-Passwortliste
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-2xl leading-relaxed">
                  Hinterlegen Sie bis zu <strong>{pdfMaxCount}</strong> wiederkehrende PDF-Passwörter (z. B. für Gehaltsabrechnungen, Kontoauszüge oder Versicherungsbelege). Beim Hochladen oder E-Mail-Import Ihrer <strong>eigenen Dokumente</strong> testet Archivium diese Liste automatisch, entfernt den Passwortschutz dauerhaft und startet OCR sowie die Indizierung.
                </p>
              </div>
              <div className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-xs tabular-nums text-slate-800 dark:text-slate-200 shrink-0">
                {pdfPasswords.length} / {pdfMaxCount} belegt
              </div>
            </div>

            {!pdfKeyPersistent && (
              <div className="p-3.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                <strong>Hinweis zur Schlüssel-Persistenz:</strong> Derzeit ist weder{' '}
                <code className="font-mono">PDF_PASSWORD_ENCRYPTION_KEY</code> noch{' '}
                <code className="font-mono">STORAGE_ENCRYPTION_KEY</code> als Server-Umgebungsvariable gesetzt. Einträge werden mit einem temporären Sitzungsschlüssel verschlüsselt und sind nach einem Server-Neustart nicht mehr lesbar. Bitte lassen Sie den Administrator eine der Variablen in <code className="font-mono">.env</code> hinterlegen.
              </div>
            )}

            <form
              onSubmit={handleAddPdfPassword}
              className="grid grid-cols-1 sm:grid-cols-12 gap-3 pt-1 text-xs items-end"
            >
              <div className="sm:col-span-4 space-y-1">
                <label className="block font-medium text-slate-700 dark:text-slate-300">
                  Bezeichnung (optional)
                </label>
                <input
                  type="text"
                  value={newPdfLabel}
                  onChange={(e) => setNewPdfLabel(e.target.value)}
                  maxLength={80}
                  disabled={pdfPasswords.length >= pdfMaxCount || savingPdfPassword}
                  placeholder="z. B. Gehaltsabrechnung, Hausbank"
                  className="w-full px-3 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 disabled:opacity-50"
                />
              </div>

              <div className="sm:col-span-5 space-y-1">
                <label className="block font-medium text-slate-700 dark:text-slate-300">
                  PDF-Passwort
                </label>
                <div className="relative">
                  <input
                    type={showNewPdfPassword ? 'text' : 'password'}
                    value={newPdfPassword}
                    onChange={(e) => setNewPdfPassword(e.target.value)}
                    autoComplete="new-password"
                    maxLength={256}
                    disabled={pdfPasswords.length >= pdfMaxCount || savingPdfPassword}
                    placeholder="Passwort zum automatischen Entsperren"
                    className="w-full pl-3 pr-9 py-2 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 disabled:opacity-50"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPdfPassword((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                    aria-label={showNewPdfPassword ? 'Passwort verbergen' : 'Passwort anzeigen'}
                  >
                    {showNewPdfPassword ? (
                      <EyeOff className="w-3.5 h-3.5" />
                    ) : (
                      <Eye className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>

              <div className="sm:col-span-3">
                <button
                  type="submit"
                  disabled={
                    pdfPasswords.length >= pdfMaxCount || savingPdfPassword || !newPdfPassword
                  }
                  className="w-full px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-lg transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {savingPdfPassword ? 'Speichert…' : 'Hinzufügen'}
                </button>
              </div>
            </form>

            {pdfPasswords.length >= pdfMaxCount && (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                Das Maximum von {pdfMaxCount} gespeicherten PDF-Passwörtern ist erreicht. Entfernen Sie einen vorhandenen Eintrag, um ein neues Passwort zu hinterlegen.
              </p>
            )}

            <div className="border-t border-slate-200 dark:border-slate-800 pt-4">
              {pdfPasswords.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                  Noch keine PDF-Passwörter hinterlegt. Sie können passwortgeschützte PDFs jederzeit auch einmalig beim Upload oder in den Dokumentdetails entsperren.
                </div>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
                  {pdfPasswords.map((entry) => (
                    <div
                      key={entry.id}
                      className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                            {entry.label || 'Ohne Bezeichnung'}
                          </span>
                          <span className="font-mono text-[11px] text-slate-400">••••••••</span>
                          {entry.decryption_unavailable && (
                            <span className="px-1.5 py-0.5 text-[10px] font-medium bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800 rounded">
                              Schlüssel geändert — bitte neu anlegen
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          Angelegt: {formatDateTimeDe(entry.created_at)} · Verwendet:{' '}
                          <span className="font-mono tabular-nums">{entry.use_count}×</span>
                          {entry.last_used_at
                            ? ` · Zuletzt: ${formatDateTimeDe(entry.last_used_at)}`
                            : ''}
                        </p>
                      </div>

                      <button
                        type="button"
                        disabled={deletingPdfId === entry.id}
                        onClick={() => void handleDeletePdfPassword(entry.id)}
                        className="px-2.5 py-1.5 text-xs font-medium text-red-700 dark:text-red-400 border border-red-200 dark:border-red-900/60 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-50 rounded-md transition-colors flex items-center gap-1 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Entfernen
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="text-[11px] text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1">
              <p>
                <strong>Datenschutz &amp; Geltungsbereich:</strong> Alle Passwörter werden mit AES-256-GCM verschlüsselt gespeichert, niemals im Klartext zurückgegeben und ausschließlich für Ihre eigenen Dokumente (Upload, E-Mail-Postfach &amp; Dokumentdetails) verwendet.
              </p>
              <p>
                Schlüsselquelle:{' '}
                <span className="font-mono text-slate-700 dark:text-slate-300">
                  {pdfKeySource === 'pdf_env'
                    ? 'PDF_PASSWORD_ENCRYPTION_KEY (ENV)'
                    : pdfKeySource === 'storage_env'
                      ? 'STORAGE_ENCRYPTION_KEY (ENV, abgeleitet)'
                      : 'Temporärer Laufzeitschlüssel'}
                </span>
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
