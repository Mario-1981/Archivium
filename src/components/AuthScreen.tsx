import React, { useEffect, useState } from 'react';
import { Fingerprint, KeyRound, Lock, Globe } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { SetupWizard } from './SetupWizard';
import type { AuthUser, DatabasePublicStatus } from '../types';

interface SsoEntry {
  id: number;
  name: string;
  provider_type: string;
  issuer_url: string;
}

interface AuthScreenProps {
  needsSetup: boolean;
  dbDriver: string;
  initialDbStatus?: DatabasePublicStatus;
  hasPasskeys: boolean;
  localLoginEnabled: boolean;
  ssoProviders: SsoEntry[];
  initialSsoError?: string | null;
  onAuthenticated: (token: string, user: AuthUser) => void;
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

export function AuthScreen({
  needsSetup,
  dbDriver,
  initialDbStatus,
  hasPasskeys,
  localLoginEnabled,
  ssoProviders,
  initialSsoError,
  onAuthenticated,
}: AuthScreenProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');

  const [challengeToken, setChallengeToken] = useState<string | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [ssoNotice, setSsoNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(initialSsoError ?? null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (initialSsoError) {
      setError(initialSsoError);
    }
  }, [initialSsoError]);

  if (needsSetup) {
    return (
      <SetupWizard
        initialDbStatus={initialDbStatus}
        onCompleted={onAuthenticated}
      />
    );
  }

  async function handleLoginSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await apiRequest<{
        requires2fa: boolean;
        challengeToken?: string;
        token?: string;
        user?: AuthUser;
      }>('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: username.trim(), password }),
      });
      if (res.requires2fa && res.challengeToken) {
        setChallengeToken(res.challengeToken);
      } else if (res.token && res.user) {
        onAuthenticated(res.token, res.user);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Anmeldung fehlgeschlagen.');
    } finally {
      setLoading(false);
    }
  }

  async function handle2faSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!challengeToken) return;
    setError(null);
    setLoading(true);
    try {
      const res = await apiRequest<{ token: string; user: AuthUser }>('/api/v1/auth/login/2fa', {
        method: 'POST',
        body: JSON.stringify({ challengeToken, code: totpCode }),
      });
      onAuthenticated(res.token, res.user);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '2FA-Prüfung fehlgeschlagen.');
    } finally {
      setLoading(false);
    }
  }

  async function handlePasskeyLogin() {
    setError(null);
    if (!window.PublicKeyCredential || !navigator.credentials) {
      setError('Dieser Browser unterstützt keine WebAuthn-Passkeys.');
      return;
    }
    setLoading(true);
    try {
      const opts = await apiRequest<{
        challenge: string;
        allowCredentials: Array<{ id: string }>;
      }>('/api/v1/auth/passkeys/login/options', {
        method: 'POST',
        body: JSON.stringify({ username: username.trim() }),
      });
      if (opts.allowCredentials.length === 0) {
        setError('Keine registrierten Passkeys für diesen Benutzernamen gefunden.');
        return;
      }

      const assertion = (await navigator.credentials.get({
        publicKey: {
          challenge: base64UrlToUint8Array(opts.challenge) as BufferSource,
          allowCredentials: opts.allowCredentials.map((c) => ({
            type: 'public-key' as const,
            id: base64UrlToUint8Array(c.id) as BufferSource,
          })),
          userVerification: 'preferred',
          timeout: 60000,
        },
      })) as PublicKeyCredential | null;

      if (!assertion) {
        setError('Passkey-Abfrage abgebrochen.');
        return;
      }

      const verified = await apiRequest<{ token: string; user: AuthUser }>(
        '/api/v1/auth/passkeys/login/verify',
        {
          method: 'POST',
          body: JSON.stringify({
            challenge: opts.challenge,
            credentialId: bufferToBase64Url(assertion.rawId),
          }),
        }
      );
      onAuthenticated(verified.token, verified.user);
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'Passkey-Anmeldung konnte in dieser Umgebung nicht abgeschlossen werden.'
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleSsoTrigger(providerId: number) {
    setError(null);
    setSsoNotice(null);
    setLoading(true);
    try {
      const res = await apiRequest<{
        providerName: string;
        authorizationUrl: string;
        callbackUrl: string;
        secretConfigured: boolean;
        postQuantumSupported?: boolean;
      }>(`/api/v1/auth/sso/${providerId}/authorize`);
      const targetUrl = new URL(res.authorizationUrl);
      if (targetUrl.protocol !== 'https:' && targetUrl.protocol !== 'http:') {
        throw new Error('Ungültige OIDC-Autorisierungs-URL.');
      }
      setSsoNotice(
        `Weiterleitung zu ${res.providerName}${
          res.postQuantumSupported ? ' (Quantensicheres ML-DSA unterstützt)' : ''
        }…`
      );
      window.location.assign(targetUrl.toString());
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'SSO-Start fehlgeschlagen.');
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col justify-between px-6 py-10">
      <div className="max-w-5xl w-full mx-auto flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-4">
        <span className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100">
          Archivium
        </span>
        <span className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
          Datenbank-Treiber: {dbDriver === 'mariadb' ? 'MariaDB' : 'SQLite'}
        </span>
      </div>

      <main className="max-w-5xl w-full mx-auto grid grid-cols-1 lg:grid-cols-12 gap-12 items-center my-10">
        <div className="lg:col-span-6 space-y-5">
          <p className="text-xs font-medium tracking-wide text-teal-700 dark:text-teal-400">
            Dokumentenverwaltung &amp; KI-Archiv
          </p>
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-slate-100 leading-tight">
            Sicherer Zugriff auf Ihr Dokumentenarchiv
          </h1>
          <p className="text-base text-slate-600 dark:text-slate-400 leading-relaxed max-w-xl">
            Integrierte OCR-Texterkennung, KI-gestützte OCR-Prüfung, automatische Kategorisierung,
            semantische Vektorsuche und Fristenkalender mit fein abgestimmter Zugriffskontrolle.
          </p>

          <dl className="grid grid-cols-2 gap-x-8 gap-y-4 pt-4 border-t border-slate-200 dark:border-slate-800 text-sm">
            <div>
              <dt className="text-slate-500 dark:text-slate-400 text-xs">Datenbank-Architektur</dt>
              <dd className="font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                SQLite lokal · MariaDB-Adapter bereit
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 dark:text-slate-400 text-xs">Authentifizierung</dt>
              <dd className="font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                Scrypt · 2FA (TOTP) · Passkey · OIDC (ML-DSA)
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 dark:text-slate-400 text-xs">Verarbeitung</dt>
              <dd className="font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                Asynchrone Job-Queue &amp; OCR-Engine
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 dark:text-slate-400 text-xs">KI-Schnittstelle</dt>
              <dd className="font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                OpenAI-kompatibel &amp; Ollama API (optional)
              </dd>
            </div>
          </dl>
        </div>

        <div className="lg:col-span-6">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8">
            {challengeToken ? (
              <form onSubmit={handle2faSubmit} className="space-y-5">
                <div>
                  <h2 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
                    Zwei-Faktor-Bestätigung (2FA)
                  </h2>
                  <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                    Geben Sie den 6-stelligen Code aus Ihrer Authenticator-App oder einen
                    Wiederherstellungscode ein.
                  </p>
                </div>

                {error && (
                  <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-sm text-red-700 dark:text-red-300">
                    {error}
                  </div>
                )}

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    TOTP-Code / Wiederherstellungscode
                  </label>
                  <input
                    type="text"
                    required
                    autoFocus
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-base font-mono tracking-widest bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                    placeholder="123456"
                  />
                </div>

                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setChallengeToken(null);
                      setTotpCode('');
                      setError(null);
                    }}
                    className="px-4 py-2.5 text-sm font-medium text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                  >
                    Zurück
                  </button>
                  <button
                    type="submit"
                    disabled={loading}
                    className="flex-1 py-2.5 px-4 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                  >
                    {loading ? 'Prüfe Code…' : 'Bestätigen'}
                  </button>
                </div>
              </form>
            ) : (
              <div className="space-y-6">
                <div>
                  <h2 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
                    Anmelden
                  </h2>
                  <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                    {localLoginEnabled
                      ? 'Melden Sie sich mit Ihren Zugangsdaten, per Passkey oder SSO an.'
                      : 'Die lokale Anmeldung ist deaktiviert. Bitte melden Sie sich über Ihren Single-Sign-On-Anbieter an.'}
                  </p>
                </div>

                {error && (
                  <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-sm text-red-700 dark:text-red-300">
                    {error}
                  </div>
                )}

                {ssoNotice && (
                  <div className="p-3 rounded-lg bg-teal-50 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-900 text-xs text-teal-800 dark:text-teal-200 break-all">
                    {ssoNotice}
                  </div>
                )}

                {localLoginEnabled ? (
                  <>
                    <form onSubmit={handleLoginSubmit} className="space-y-4">
                      <div className="space-y-1.5">
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                          Benutzername
                        </label>
                        <input
                          type="text"
                          required
                          autoComplete="username"
                          value={username}
                          onChange={(e) => setUsername(e.target.value)}
                          className="w-full px-3.5 py-2.5 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                          placeholder="z.B. admin"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                          Passwort
                        </label>
                        <input
                          type="password"
                          required
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          className="w-full px-3.5 py-2.5 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={loading}
                        className="w-full py-2.5 px-4 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer"
                      >
                        <Lock className="w-4 h-4" />
                        {loading ? 'Anmeldung läuft…' : 'Mit Passwort anmelden'}
                      </button>
                    </form>

                    {(hasPasskeys || ssoProviders.length > 0) && (
                      <div className="pt-5 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
                        {hasPasskeys && (
                          <button
                            type="button"
                            onClick={handlePasskeyLogin}
                            disabled={loading}
                            className="w-full py-2.5 px-4 text-sm font-medium text-slate-800 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer"
                          >
                            <Fingerprint className="w-4 h-4" />
                            Mit Passkey (WebAuthn) anmelden
                          </button>
                        )}

                        {ssoProviders.map((provider) => (
                          <button
                            key={provider.id}
                            type="button"
                            onClick={() => handleSsoTrigger(provider.id)}
                            className="w-full py-2.5 px-4 text-sm font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer"
                          >
                            <Globe className="w-4 h-4" />
                            SSO via {provider.name} ({provider.provider_type.toUpperCase()})
                          </button>
                        ))}
                      </div>
                    )}

                    {!hasPasskeys && ssoProviders.length === 0 && (
                      <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-2 pt-2">
                        <KeyRound className="w-3.5 h-3.5 shrink-0" />
                        2FA, Passkeys und OIDC-SSO können nach der Anmeldung unter Sicherheit aktiviert werden.
                      </p>
                    )}
                  </>
                ) : (
                  <div className="space-y-4">
                    {ssoProviders.length > 0 ? (
                      <div className="space-y-2.5">
                        {ssoProviders.map((provider) => (
                          <button
                            key={provider.id}
                            type="button"
                            disabled={loading}
                            onClick={() => handleSsoTrigger(provider.id)}
                            className="w-full py-3 px-4 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer"
                          >
                            <Globe className="w-4 h-4" />
                            Mit {provider.name} anmelden ({provider.provider_type.toUpperCase()})
                          </button>
                        ))}
                      </div>
                    ) : (
                      <div className="p-4 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-300 space-y-1.5">
                        <p className="font-medium">
                          Kein aktiver SSO-Anbieter verfügbar und lokaler Login ist ausgeschaltet.
                        </p>
                        <p>
                          Setzen Sie im Notfall die Umgebungsvariable{' '}
                          <code className="font-mono font-semibold">AUTH_LOCAL_LOGIN_ENABLED=true</code>{' '}
                          und starten Sie den Server/Container neu, um den lokalen Login sofort wieder freizuschalten.
                        </p>
                      </div>
                    )}

                    <p className="text-xs text-slate-500 dark:text-slate-400 flex items-start gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                      <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>
                        Passwort- und Passkey-Anmeldung sind administrativ deaktiviert. Für den Notfallzugang
                        kann der Administrator <code className="font-mono">AUTH_LOCAL_LOGIN_ENABLED=true</code>{' '}
                        über die Server-Umgebung aktivieren.
                      </span>
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </main>

      <footer className="max-w-5xl w-full mx-auto border-t border-slate-200 dark:border-slate-800 pt-4 text-xs text-slate-500 dark:text-slate-400 flex items-center justify-between">
        <span>Archivium Dokumentenverwaltung</span>
        <span>Lokale Datenhaltung · Ende-zu-Ende-Rechtekontrolle</span>
      </footer>
    </div>
  );
}
