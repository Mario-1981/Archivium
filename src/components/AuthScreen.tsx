import React, { useEffect, useRef, useState } from 'react';
import { Fingerprint, Lock, Globe } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { SetupWizard } from './SetupWizard';
import { ArchiviumLogo } from './ArchiviumLogo';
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
  suppressAutoSso?: boolean;
  loggedOutNotice?: boolean;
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
  initialDbStatus,
  hasPasskeys,
  localLoginEnabled,
  ssoProviders,
  initialSsoError,
  suppressAutoSso = false,
  loggedOutNotice = false,
  onAuthenticated,
}: AuthScreenProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');

  const [challengeToken, setChallengeToken] = useState<string | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [ssoNotice, setSsoNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(initialSsoError ?? null);
  const [loading, setLoading] = useState(false);
  const autoSsoStartedRef = useRef(false);

  const singleAutoOidcProvider =
    !needsSetup &&
    !localLoginEnabled &&
    ssoProviders.length === 1 &&
    ssoProviders[0]?.provider_type === 'oidc'
      ? ssoProviders[0]
      : null;

  useEffect(() => {
    if (initialSsoError) {
      setError(initialSsoError);
    }
  }, [initialSsoError]);

  useEffect(() => {
    if (
      !singleAutoOidcProvider ||
      suppressAutoSso ||
      initialSsoError ||
      autoSsoStartedRef.current
    ) {
      return;
    }
    autoSsoStartedRef.current = true;
    void handleSsoTrigger(singleAutoOidcProvider.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [singleAutoOidcProvider?.id, suppressAutoSso, initialSsoError]);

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
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col items-center justify-center px-4 sm:px-6 py-10">
      <main className="w-full max-w-md space-y-6">
        <div className="flex flex-col items-center text-center gap-3">
          <ArchiviumLogo size="lg" showWordmark={false} />
          <span className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Archivium
          </span>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 sm:p-8">
          {challengeToken ? (
            <form onSubmit={handle2faSubmit} className="space-y-5">
              <div>
                <h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                  Zwei-Faktor-Bestätigung
                </h1>
                <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                  Code aus Ihrer Authenticator-App oder Wiederherstellungscode eingeben.
                </p>
              </div>

              {error && (
                <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-sm text-red-700 dark:text-red-300">
                  {error}
                </div>
              )}

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Bestätigungscode
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-base font-mono tracking-widest bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-700/30 focus:border-teal-700"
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
                  className="px-4 py-2.5 text-sm font-medium text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  Zurück
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="flex-1 py-2.5 px-4 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                >
                  {loading ? 'Prüfe Code…' : 'Bestätigen'}
                </button>
              </div>
            </form>
          ) : (
            <div className="space-y-5">
              <div>
                <h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                  Anmelden
                </h1>
                {!localLoginEnabled && (
                  <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                    Bitte melden Sie sich über Ihren Single-Sign-On-Anbieter an.
                  </p>
                )}
              </div>

              {loggedOutNotice && !error && !ssoNotice && (
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-300">
                  Sie wurden erfolgreich abgemeldet.
                </div>
              )}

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
                        autoFocus
                        autoComplete="username"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        className="w-full px-3.5 py-2.5 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-700/30 focus:border-teal-700"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Passwort
                      </label>
                      <input
                        type="password"
                        required
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        className="w-full px-3.5 py-2.5 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-700/30 focus:border-teal-700"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={loading}
                      className="w-full py-2.5 px-4 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
                    >
                      <Lock className="w-4 h-4 shrink-0" />
                      <span>{loading ? 'Anmeldung läuft…' : 'Anmelden'}</span>
                    </button>
                  </form>

                  {(hasPasskeys || ssoProviders.length > 0) && (
                    <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
                      {hasPasskeys && (
                        <button
                          type="button"
                          onClick={handlePasskeyLogin}
                          disabled={loading}
                          className="w-full py-2.5 px-4 text-sm font-medium text-slate-800 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
                        >
                          <Fingerprint className="w-4 h-4 shrink-0" />
                          <span>Mit Passkey anmelden</span>
                        </button>
                      )}

                      {ssoProviders.map((provider) => (
                        <button
                          key={provider.id}
                          type="button"
                          onClick={() => handleSsoTrigger(provider.id)}
                          disabled={loading}
                          className="w-full py-2.5 px-4 text-sm font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
                        >
                          <Globe className="w-4 h-4 shrink-0" />
                          <span className="truncate">
                            {loading
                              ? `Weiterleitung zu ${provider.name}…`
                              : `Mit ${provider.name} anmelden`}
                          </span>
                        </button>
                      ))}
                    </div>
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
                          className="w-full py-2.5 px-4 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
                        >
                          <Globe className="w-4 h-4 shrink-0" />
                          <span className="truncate">
                            {loading
                              ? `Weiterleitung zu ${provider.name}…`
                              : `Mit ${provider.name} anmelden`}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="p-4 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-300 space-y-1.5">
                      <p className="font-medium">
                        Kein aktiver SSO-Anbieter verfügbar und lokaler Login ist deaktiviert.
                      </p>
                      <p>
                        Setzen Sie im Notfall{' '}
                        <code className="font-mono font-semibold">AUTH_LOCAL_LOGIN_ENABLED=true</code>{' '}
                        und starten Sie den Server neu.
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
