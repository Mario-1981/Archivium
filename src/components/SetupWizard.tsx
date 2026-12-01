import React, { useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Database,
  Lock,
  PlugZap,
  ShieldCheck,
  Sliders,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { AuthUser, DatabasePublicStatus, MariaDbTestResult } from '../types';

interface SetupWizardProps {
  initialDbStatus?: DatabasePublicStatus;
  onCompleted: (token: string, user: AuthUser) => void;
}

export function SetupWizard({ initialDbStatus, onCompleted }: SetupWizardProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);

  // Step 1: Database
  const [dbDriver, setDbDriver] = useState<'sqlite' | 'mariadb'>(
    initialDbStatus?.activeDriver || 'sqlite'
  );
  const [sqliteFilename, setSqliteFilename] = useState(
    initialDbStatus?.sqliteFilename || 'archivium.db'
  );
  const [mariaHost, setMariaHost] = useState(initialDbStatus?.mariadb.host || '');
  const [mariaPort, setMariaPort] = useState(String(initialDbStatus?.mariadb.port || 3306));
  const [mariaUser, setMariaUser] = useState(initialDbStatus?.mariadb.user || 'archivium');
  const [mariaPassword, setMariaPassword] = useState('');
  const [mariaDatabase, setMariaDatabase] = useState(
    initialDbStatus?.mariadb.database || 'archivium'
  );
  const [mariaSsl, setMariaSsl] = useState(initialDbStatus?.mariadb.ssl || false);
  const [testingDb, setTestingDb] = useState(false);
  const [dbTestResult, setDbTestResult] = useState<MariaDbTestResult | null>(null);
  const envLocks = initialDbStatus?.envLocks;

  // Step 2: Admin User
  const [username, setUsername] = useState('admin');
  const [displayName, setDisplayName] = useState('Administrator');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [seedSampleData, setSeedSampleData] = useState(true);

  // Step 3: OCR & AI
  const [ocrLanguage, setOcrLanguage] = useState('deu+eng');
  const [aiEnabled, setAiEnabled] = useState(true);
  const [autoVerifyOcr, setAutoVerifyOcr] = useState(true);
  const [autoCategorize, setAutoCategorize] = useState(true);
  const [autoCalendar, setAutoCalendar] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const passwordScore = (() => {
    let score = 0;
    if (password.length >= 8) score++;
    if (password.length >= 12) score++;
    if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score++;
    if (/\d/.test(password) && /[^A-Za-z0-9]/.test(password)) score++;
    return score;
  })();

  const passwordStrengthLabel =
    password.length === 0
      ? 'Mindestens 8 Zeichen'
      : passwordScore <= 1
        ? 'Schwach'
        : passwordScore === 2
          ? 'Mittel'
          : passwordScore === 3
            ? 'Gut'
            : 'Stark';

  async function handleTestMariaDb() {
    setError(null);
    setDbTestResult(null);
    setTestingDb(true);
    try {
      const res = await apiRequest<MariaDbTestResult>('/api/v1/setup/test-mariadb', {
        method: 'POST',
        body: JSON.stringify({
          host: mariaHost.trim(),
          port: Number(mariaPort || 3306),
          user: mariaUser.trim(),
          password: mariaPassword,
          database: mariaDatabase.trim(),
          ssl: mariaSsl,
        }),
      });
      setDbTestResult(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Verbindungstest fehlgeschlagen.');
    } finally {
      setTestingDb(false);
    }
  }

  function validateStepAndAdvance(targetStep: 1 | 2 | 3) {
    setError(null);
    if (step === 1 && targetStep > 1 && dbDriver === 'mariadb') {
      if (!mariaHost.trim() || !mariaUser.trim() || !mariaDatabase.trim()) {
        setError('Bitte Host, Benutzername und Datenbankname für MariaDB ausfüllen.');
        return;
      }
    }
    if (step === 2 && targetStep > 2) {
      const normalizedUsername = username.trim();
      if (!/^[a-zA-Z0-9._-]{3,64}$/.test(normalizedUsername)) {
        setError(
          'Der Benutzername muss 3–64 Zeichen lang sein und darf nur Buchstaben, Ziffern, Punkt, Unterstrich oder Bindestrich enthalten.'
        );
        return;
      }
      if (displayName.trim().length < 2) {
        setError('Bitte einen gültigen Anzeigenamen eingeben.');
        return;
      }
      if (email.trim() && !email.includes('@')) {
        setError('Bitte eine gültige E-Mail-Adresse eingeben oder das Feld leer lassen.');
        return;
      }
      if (password.length < 8) {
        setError('Das Passwort muss mindestens 8 Zeichen lang sein.');
        return;
      }
      if (password !== passwordConfirm) {
        setError('Die beiden Passwörter stimmen nicht überein.');
        return;
      }
    }
    setStep(targetStep);
  }

  async function handleCompleteSetup() {
    setError(null);
    if (!/^[a-zA-Z0-9._-]{3,64}$/.test(username.trim())) {
      setError('Bitte prüfen Sie den Benutzernamen in Schritt 2.');
      setStep(2);
      return;
    }
    if (password.length < 8 || password !== passwordConfirm) {
      setError('Bitte prüfen Sie das Administrator-Passwort in Schritt 2.');
      setStep(2);
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiRequest<{ token: string; user: AuthUser }>('/api/v1/auth/setup', {
        method: 'POST',
        body: JSON.stringify({
          dbDriver,
          sqliteFilename: sqliteFilename.trim() || 'archivium.db',
          mariadb:
            dbDriver === 'mariadb'
              ? {
                  host: mariaHost.trim(),
                  port: Number(mariaPort || 3306),
                  user: mariaUser.trim(),
                  database: mariaDatabase.trim(),
                  ssl: mariaSsl,
                }
              : undefined,
          mariadbPassword: dbDriver === 'mariadb' ? mariaPassword : undefined,
          username: username.trim(),
          displayName: displayName.trim(),
          email: email.trim() || null,
          password,
          seedSampleData,
          ocrLanguage,
          aiEnabled,
          autoVerifyOcr,
          autoCategorize,
          autoCalendar,
        }),
      });
      onCompleted(res.token, res.user);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Ersteinrichtung fehlgeschlagen.');
    } finally {
      setSubmitting(false);
    }
  }

  const steps: Array<{ num: 1 | 2 | 3; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { num: 1, label: '01. Datenbank', icon: Database },
    { num: 2, label: '02. Administrator', icon: ShieldCheck },
    { num: 3, label: '03. OCR, KI & Abschluss', icon: Sliders },
  ];

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col justify-between px-6 py-8">
      <header className="max-w-4xl w-full mx-auto flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-4">
        <span className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100">
          Archivium
        </span>
        <span className="text-xs text-slate-500 dark:text-slate-400">
          Ersteinrichtungsassistent
        </span>
      </header>

      <main className="max-w-4xl w-full mx-auto my-8 space-y-6">
        <div className="space-y-2">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Archivium einrichten
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Konfigurieren Sie Ihre Datenbank (SQLite oder MariaDB), legen Sie das erste
            Administrator-Konto fest und aktivieren Sie OCR &amp; KI. Später können Sie jederzeit
            verlustfrei zwischen SQLite und MariaDB konvertieren.
          </p>
        </div>

        {/* Stepper */}
        <nav
          aria-label="Einrichtungsschritte"
          className="grid grid-cols-3 gap-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-1.5"
        >
          {steps.map((s) => {
            const Icon = s.icon;
            const active = step === s.num;
            const done = step > s.num;
            return (
              <button
                key={s.num}
                type="button"
                onClick={() => {
                  if (s.num <= step) setStep(s.num);
                }}
                className={`py-2.5 px-3 rounded-lg text-xs font-medium flex items-center justify-center gap-2 transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-teal-700 text-white'
                    : done
                      ? 'text-teal-800 dark:text-teal-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer'
                      : 'text-slate-400 dark:text-slate-500 cursor-default'
                }`}
              >
                {done ? <Check className="w-3.5 h-3.5 shrink-0" /> : <Icon className="w-3.5 h-3.5 shrink-0" />}
                <span className="truncate">{s.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Card Container */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 sm:p-8 space-y-6">
          {error && (
            <div className="p-3.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-sm text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          {/* STEP 1: DATABASE */}
          {step === 1 && (
            <div className="space-y-6">
              <div>
                <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                  Datenbank-Engine auswählen
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Starten Sie sofort lokal mit SQLite oder verbinden Sie direkt einen MariaDB-Server.
                  Ein späterer Wechsel inkl. Live-Konvertierung ist in beide Richtungen möglich.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <button
                  type="button"
                  disabled={Boolean(envLocks?.DB_DRIVER) && dbDriver !== 'sqlite'}
                  onClick={() => {
                    if (envLocks?.DB_DRIVER) return;
                    setDbDriver('sqlite');
                    setError(null);
                  }}
                  className={`p-5 rounded-xl border text-left transition-colors space-y-1.5 ${
                    Boolean(envLocks?.DB_DRIVER) && dbDriver !== 'sqlite'
                      ? 'opacity-50 cursor-not-allowed border-slate-200 dark:border-slate-800'
                      : dbDriver === 'sqlite'
                        ? 'border-teal-700 bg-teal-50/40 dark:bg-teal-950/30 cursor-pointer'
                        : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 cursor-pointer'
                  }`}
                >
                  <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    SQLite (Empfohlen für Schnellstart)
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                    Zero-Config-Datenbank im WAL-Modus direkt im Verzeichnis{' '}
                    <code className="font-mono">./data/</code>. Kein externer Server nötig.
                  </p>
                </button>

                <button
                  type="button"
                  disabled={Boolean(envLocks?.DB_DRIVER) && dbDriver !== 'mariadb'}
                  onClick={() => {
                    if (envLocks?.DB_DRIVER) return;
                    setDbDriver('mariadb');
                    setError(null);
                  }}
                  className={`p-5 rounded-xl border text-left transition-colors space-y-1.5 ${
                    Boolean(envLocks?.DB_DRIVER) && dbDriver !== 'mariadb'
                      ? 'opacity-50 cursor-not-allowed border-slate-200 dark:border-slate-800'
                      : dbDriver === 'mariadb'
                        ? 'border-teal-700 bg-teal-50/40 dark:bg-teal-950/30 cursor-pointer'
                        : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 cursor-pointer'
                  }`}
                >
                  <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    MariaDB 10.11 / 11.x Server
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                    Für Teams und Multi-Node-Deployments. Tabellen &amp; Indizes werden beim Setup
                    automatisch angelegt.
                  </p>
                </button>
              </div>

              {envLocks?.DB_DRIVER && (
                <p className="text-xs text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 shrink-0" />
                  DB_DRIVER ist über eine Server-Umgebungsvariable fest vorgegeben und schreibgeschützt.
                </p>
              )}

              {dbDriver === 'sqlite' ? (
                <div className="space-y-1.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                    <span>
                      SQLite-Dateiname (innerhalb von <code className="font-mono">./data/</code>)
                    </span>
                    {envLocks?.SQLITE_PATH && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400">
                        <Lock className="w-3 h-3" /> ENV · Schreibgeschützt
                      </span>
                    )}
                  </label>
                  <input
                    type="text"
                    disabled={Boolean(envLocks?.SQLITE_PATH)}
                    readOnly={Boolean(envLocks?.SQLITE_PATH)}
                    value={sqliteFilename}
                    onChange={(e) => setSqliteFilename(e.target.value)}
                    className={`w-full max-w-sm px-3.5 py-2 text-sm font-mono border rounded-lg ${
                      envLocks?.SQLITE_PATH
                        ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                        : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                    }`}
                  />
                </div>
              ) : (
                <div className="space-y-4 pt-3 border-t border-slate-200 dark:border-slate-800">
                  <div className="grid grid-cols-1 sm:grid-cols-6 gap-4">
                    <div className="sm:col-span-4 space-y-1">
                      <label className="flex items-center justify-between text-xs font-medium text-slate-700 dark:text-slate-300">
                        <span>MariaDB-Host / IP</span>
                        {envLocks?.MARIADB_HOST && (
                          <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400">
                            <Lock className="w-3 h-3" /> ENV
                          </span>
                        )}
                      </label>
                      <input
                        type="text"
                        disabled={Boolean(envLocks?.MARIADB_HOST)}
                        readOnly={Boolean(envLocks?.MARIADB_HOST)}
                        value={mariaHost}
                        onChange={(e) => setMariaHost(e.target.value)}
                        placeholder="z.B. db.meine-domain.de oder 127.0.0.1"
                        className={`w-full px-3.5 py-2 text-sm font-mono border rounded-lg ${
                          envLocks?.MARIADB_HOST
                            ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                            : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                        }`}
                      />
                    </div>
                    <div className="sm:col-span-2 space-y-1">
                      <label className="flex items-center justify-between text-xs font-medium text-slate-700 dark:text-slate-300">
                        <span>Port</span>
                        {envLocks?.MARIADB_PORT && (
                          <Lock className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                        )}
                      </label>
                      <input
                        type="number"
                        disabled={Boolean(envLocks?.MARIADB_PORT)}
                        readOnly={Boolean(envLocks?.MARIADB_PORT)}
                        value={mariaPort}
                        onChange={(e) => setMariaPort(e.target.value)}
                        className={`w-full px-3.5 py-2 text-sm font-mono tabular-nums border rounded-lg ${
                          envLocks?.MARIADB_PORT
                            ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                            : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                        }`}
                      />
                    </div>
                    <div className="sm:col-span-2 space-y-1">
                      <label className="flex items-center justify-between text-xs font-medium text-slate-700 dark:text-slate-300">
                        <span>Datenbankname</span>
                        {envLocks?.MARIADB_DATABASE && (
                          <Lock className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                        )}
                      </label>
                      <input
                        type="text"
                        disabled={Boolean(envLocks?.MARIADB_DATABASE)}
                        readOnly={Boolean(envLocks?.MARIADB_DATABASE)}
                        value={mariaDatabase}
                        onChange={(e) => setMariaDatabase(e.target.value)}
                        placeholder="archivium"
                        className={`w-full px-3.5 py-2 text-sm font-mono border rounded-lg ${
                          envLocks?.MARIADB_DATABASE
                            ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                            : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                        }`}
                      />
                    </div>
                    <div className="sm:col-span-2 space-y-1">
                      <label className="flex items-center justify-between text-xs font-medium text-slate-700 dark:text-slate-300">
                        <span>Benutzername</span>
                        {envLocks?.MARIADB_USER && (
                          <Lock className="w-3 h-3 text-amber-700 dark:text-amber-400" />
                        )}
                      </label>
                      <input
                        type="text"
                        disabled={Boolean(envLocks?.MARIADB_USER)}
                        readOnly={Boolean(envLocks?.MARIADB_USER)}
                        value={mariaUser}
                        onChange={(e) => setMariaUser(e.target.value)}
                        placeholder="archivium"
                        className={`w-full px-3.5 py-2 text-sm font-mono border rounded-lg ${
                          envLocks?.MARIADB_USER
                            ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                            : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                        }`}
                      />
                    </div>
                    <div className="sm:col-span-2 space-y-1">
                      <label className="flex items-center justify-between text-xs font-medium text-slate-700 dark:text-slate-300">
                        <span>Passwort</span>
                        {initialDbStatus?.mariadbPasswordFromEnv && (
                          <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400">
                            <Lock className="w-3 h-3" /> ENV
                          </span>
                        )}
                      </label>
                      <input
                        type="password"
                        disabled={Boolean(initialDbStatus?.mariadbPasswordFromEnv)}
                        readOnly={Boolean(initialDbStatus?.mariadbPasswordFromEnv)}
                        value={mariaPassword}
                        onChange={(e) => setMariaPassword(e.target.value)}
                        placeholder={
                          initialDbStatus?.mariadbPasswordFromEnv
                            ? 'Über ENV (Schreibgeschützt)'
                            : 'Datenbank-Passwort'
                        }
                        className={`w-full px-3.5 py-2 text-sm border rounded-lg ${
                          initialDbStatus?.mariadbPasswordFromEnv
                            ? 'bg-slate-100 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-500 cursor-not-allowed'
                            : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700'
                        }`}
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <label
                      className={`flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 ${
                        envLocks?.MARIADB_SSL ? 'cursor-not-allowed opacity-75' : 'cursor-pointer'
                      }`}
                    >
                      <input
                        type="checkbox"
                        disabled={Boolean(envLocks?.MARIADB_SSL)}
                        checked={mariaSsl}
                        onChange={(e) => setMariaSsl(e.target.checked)}
                        className="rounded border-slate-300 text-teal-700"
                      />
                      <span>TLS/SSL-Verbindung verwenden</span>
                      {envLocks?.MARIADB_SSL && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400">
                          <Lock className="w-3 h-3" /> ENV
                        </span>
                      )}
                    </label>

                    <button
                      type="button"
                      onClick={() => void handleTestMariaDb()}
                      disabled={testingDb}
                      className="px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-100 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg flex items-center gap-1.5 cursor-pointer"
                    >
                      <PlugZap className="w-3.5 h-3.5" />
                      {testingDb ? 'Teste Verbindung…' : 'MariaDB-Verbindung testen'}
                    </button>
                  </div>

                  {dbTestResult && (
                    <div className="p-3.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-900 dark:text-emerald-200 space-y-1">
                      <p className="font-semibold">
                        Verbindung erfolgreich: {dbTestResult.version} ({dbTestResult.latencyMs} ms)
                      </p>
                      <p>
                        Datenbank existiert: {dbTestResult.databaseExists ? 'Ja' : 'Wird automatisch angelegt'} · Vorhandene Tabellen: {dbTestResult.existingTables.length}
                      </p>
                    </div>
                  )}

                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Sicherheitshinweis: Das MariaDB-Passwort wird niemals im Klartext in Dateien
                    gespeichert, sondern nur im Arbeitsspeicher des Servers gehalten. Für dauerhafte
                    Neustarts hinterlegen Sie <code className="font-mono">MARIADB_PASSWORD</code> in
                    den Server-Umgebungsvariablen.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* STEP 2: ADMIN ACCOUNT */}
          {step === 2 && (
            <div className="space-y-5">
              <div>
                <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                  Administrator-Konto festlegen
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Dieses Konto wird automatisch Mitglied der Gruppe{' '}
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    Administratoren
                  </span>{' '}
                  und erhält alle Einzelberechtigungen. Das Passwort wird serverseitig mit{' '}
                  <code className="font-mono">scrypt</code> gehasht.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Benutzername (für die Anmeldung)
                  </label>
                  <input
                    type="text"
                    required
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="admin"
                    className="w-full px-3.5 py-2.5 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Anzeigename
                  </label>
                  <input
                    type="text"
                    required
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Max Mustermann"
                    className="w-full px-3.5 py-2.5 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  />
                </div>

                <div className="sm:col-span-2 space-y-1.5">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    E-Mail-Adresse (optional)
                  </label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="Optional — z.B. admin@firma.de"
                    className="w-full px-3.5 py-2.5 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Passwort
                    </label>
                    <span
                      className={`text-xs font-medium ${
                        passwordScore >= 3
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : passwordScore === 2
                            ? 'text-amber-700 dark:text-amber-400'
                            : 'text-slate-500'
                      }`}
                    >
                      {passwordStrengthLabel}
                    </span>
                  </div>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Mindestens 8 Zeichen"
                    className="w-full px-3.5 py-2.5 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Passwort bestätigen
                    </label>
                    {passwordConfirm.length > 0 && (
                      <span
                        className={`text-xs font-medium ${
                          password === passwordConfirm
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-red-600 dark:text-red-400'
                        }`}
                      >
                        {password === passwordConfirm ? 'Stimmt überein' : 'Weicht ab'}
                      </span>
                    )}
                  </div>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={passwordConfirm}
                    onChange={(e) => setPasswordConfirm(e.target.value)}
                    placeholder="Passwort wiederholen"
                    className="w-full px-3.5 py-2.5 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                  />
                </div>
              </div>

              <label className="flex items-start gap-3 pt-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={seedSampleData}
                  onChange={(e) => setSeedSampleData(e.target.checked)}
                  className="mt-1 rounded border-slate-300 text-teal-700"
                />
                <span className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Beispiel-Archiv anlegen (4 deutschsprachige Musterdokumente, Gruppen, OCR-Prüfungen
                  und KI-Fristen im Kalender zum sofortigen Testen)
                </span>
              </label>
            </div>
          )}

          {/* STEP 3: OCR, AI & SUMMARY */}
          {step === 3 && (
            <div className="space-y-6">
              <div>
                <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                  OCR, KI-Automatisierung &amp; Zusammenfassung
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Legen Sie fest, welche Verarbeitungsschritte beim Upload neuer Dokumente
                  automatisch durch die asynchrone Job-Queue laufen.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-3 text-sm">
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Standard-OCR-Sprachen (Tesseract)
                    </label>
                    <select
                      value={ocrLanguage}
                      onChange={(e) => setOcrLanguage(e.target.value)}
                      className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg"
                    >
                      <option value="deu+eng">Deutsch + Englisch (deu+eng)</option>
                      <option value="deu">Nur Deutsch (deu)</option>
                      <option value="eng">Nur Englisch (eng)</option>
                    </select>
                  </div>

                  <label className="flex items-center gap-2.5 cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={aiEnabled}
                      onChange={(e) => setAiEnabled(e.target.checked)}
                      className="rounded border-slate-300 text-teal-700"
                    />
                    <span className="text-xs text-slate-700 dark:text-slate-300">
                      KI-Pipeline aktivieren (sobald OpenAI-kompatible API oder Ollama API eingerichtet ist)
                    </span>
                  </label>
                  <label className="flex items-center gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!aiEnabled}
                      checked={autoVerifyOcr}
                      onChange={(e) => setAutoVerifyOcr(e.target.checked)}
                      className="rounded border-slate-300 text-teal-700"
                    />
                    <span className="text-xs text-slate-700 dark:text-slate-300">
                      OCR-Ergebnisse automatisch durch KI prüfen lassen
                    </span>
                  </label>
                  <label className="flex items-center gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!aiEnabled}
                      checked={autoCategorize}
                      onChange={(e) => setAutoCategorize(e.target.checked)}
                      className="rounded border-slate-300 text-teal-700"
                    />
                    <span className="text-xs text-slate-700 dark:text-slate-300">
                      Dokumente automatisch kategorisieren &amp; verschlagworten
                    </span>
                  </label>
                  <label className="flex items-center gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!aiEnabled}
                      checked={autoCalendar}
                      onChange={(e) => setAutoCalendar(e.target.checked)}
                      className="rounded border-slate-300 text-teal-700"
                    />
                    <span className="text-xs text-slate-700 dark:text-slate-300">
                      Termine &amp; Fristen automatisch in den Kalender eintragen
                    </span>
                  </label>
                </div>

                {/* Review summary */}
                <div className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-2.5 text-xs">
                  <p className="font-semibold text-slate-900 dark:text-slate-100">
                    Zusammenfassung der Einrichtung
                  </p>
                  <dl className="divide-y divide-slate-200 dark:divide-slate-800">
                    <div className="py-2 flex justify-between gap-2">
                      <dt className="text-slate-500">Datenbank</dt>
                      <dd className="font-mono text-slate-900 dark:text-slate-100 text-right">
                        {dbDriver === 'mariadb'
                          ? `MariaDB (${mariaHost}:${mariaPort}/${mariaDatabase})`
                          : `SQLite (./data/${sqliteFilename})`}
                      </dd>
                    </div>
                    <div className="py-2 flex justify-between gap-2">
                      <dt className="text-slate-500">Administrator</dt>
                      <dd className="text-slate-900 dark:text-slate-100 text-right">
                        {displayName} (@{username.trim()}){email.trim() ? ` · ${email.trim()}` : ''}
                      </dd>
                    </div>
                    <div className="py-2 flex justify-between gap-2">
                      <dt className="text-slate-500">Musterdaten</dt>
                      <dd className="text-slate-900 dark:text-slate-100">
                        {seedSampleData ? 'Ja (4 Beispieldokumente)' : 'Leeres Archiv'}
                      </dd>
                    </div>
                    <div className="py-2 flex justify-between gap-2">
                      <dt className="text-slate-500">KI &amp; OCR</dt>
                      <dd className="text-slate-900 dark:text-slate-100">
                        {ocrLanguage} · {aiEnabled ? 'KI aktiv' : 'Nur OCR'}
                      </dd>
                    </div>
                  </dl>
                </div>
              </div>
            </div>
          )}

          {/* Footer Controls */}
          <div className="pt-5 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
            {step > 1 ? (
              <button
                type="button"
                onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
                className="px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg flex items-center gap-1.5 cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
                Zurück
              </button>
            ) : (
              <span />
            )}

            {step < 3 ? (
              <button
                type="button"
                onClick={() => validateStepAndAdvance(step === 1 ? 2 : 3)}
                className="px-5 py-2.5 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg flex items-center gap-2 cursor-pointer whitespace-nowrap"
              >
                Weiter
                <ArrowRight className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleCompleteSetup()}
                className="px-5 py-2.5 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg flex items-center gap-2 cursor-pointer whitespace-nowrap"
              >
                <ShieldCheck className="w-4 h-4" />
                {submitting ? 'Richte Archivium ein…' : 'Einrichtung abschließen & anmelden'}
              </button>
            )}
          </div>
        </div>
      </main>

      <footer className="max-w-4xl w-full mx-auto border-t border-slate-200 dark:border-slate-800 pt-4 text-xs text-slate-500 dark:text-slate-400 flex items-center justify-between">
        <span>Archivium Dokumentenverwaltung</span>
        <span>SQLite ↔ MariaDB jederzeit konvertierbar</span>
      </footer>
    </div>
  );
}
