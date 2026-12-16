# Archivium

**Archivium** ist ein selbstgehostetes Dokumentenmanagementsystem (DMS) für Privatpersonen, Teams und Unternehmen — mit integrierter OCR-Texterkennung, durchsuchbaren Archiv-PDFs, Entsperren passwortgeschützter PDFs, Smartphone-Foto-Scanner (PWA), automatischem E-Mail-Import, Kalender-Synchronisation, clientseitig AES-256-GCM-verschlüsseltem S3-/WebDAV-Speicher, quantensicherem OIDC-SSO (**Pocket ID** mit **ML-DSA-65 / ML-DSA-87**) sowie einer optionalen, vollständig API-basierten KI-Pipeline.

![Docker Alpine Multi-Arch](https://img.shields.io/badge/Docker-Alpine%20amd64%20%7C%20arm64-2496ED?logo=docker&logoColor=white)
![Node.js 22](https://img.shields.io/badge/Node.js-22-339933?logo=nodedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-React%2019%20%2B%20Express-3178C6?logo=typescript&logoColor=white)
![Post-Quantum OIDC](https://img.shields.io/badge/OIDC-ML--DSA--65%20%7C%20ML--DSA--87-0f766e)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

---

## Inhaltsverzeichnis

- [Funktionsumfang](#funktionsumfang)
- [Schnellstart mit Docker (empfohlen)](#schnellstart-mit-docker-empfohlen)
- [Lokale Entwicklung](#lokale-entwicklung)
- [Konfiguration & Umgebungsvariablen](#konfiguration--umgebungsvariablen)
- [SSO mit Pocket ID & Quantensicheren Signaturen (ML-DSA)](#sso-mit-pocket-id--quantensicheren-signaturen-ml-dsa)
- [Verschlüsselter Speicher, Backup & Wiederherstellung](#verschlüsselter-speicher-backup--wiederherstellung)
- [Tech-Stack](#tech-stack)
- [Lizenz](#lizenz)

---

## Funktionsumfang

### Dokumentenarchiv, OCR & PDF-Verarbeitung
- **Strukturierte Ablage:** Automatische Archiv-Seriennummern (ASN), Korrespondenten, Dokumenttypen, Schlagwörter, Dokumentdatum und Volltextsuche.
- **Integrierte OCR-Engine:** Lokale Texterkennung per `tesseract.js` (Sprachpakete frei konfigurierbar, z. B. `deu+eng`) sowie native PDF-Textextraktion.
- **Durchsuchbare Archiv-PDFs:** Erzeugt PDF-Archivkopien mit eingebettetem OCR-Textlayer (`pdf-lib`).
- **Passwortgeschützte PDFs:**
  - **Einmaliges Entsperren:** Passwort direkt beim Upload oder nachträglich in den Dokumentdetails eingeben — der PDF-Passwortschutz wird dauerhaft entfernt und das Dokument automatisch indiziert.
  - **Persönliche Passwortliste:** Jeder Benutzer kann bis zu **10 eigene Passwörter** AES-256-GCM-verschlüsselt hinterlegen, mit denen Archivium eigene PDF-Uploads und per E-Mail importierte PDFs automatisch entsperrt.
- **Smartphone-/Tablet-Scanner (PWA):** Direkte Dokumentenaufnahme per Kamera, automatische Kanten- und Perspektivkorrektur, Scan-Filter sowie optionale Vision-LLM-Verfeinerung.

### Optionale KI-Pipeline (API-only)
KI-Funktionen bleiben standardmäßig inaktiv, bis ein Endpunkt konfiguriert wird. Unterstützt werden:
- **OpenAI-kompatible APIs** (OpenAI, LiteLLM, vLLM, kompatible Gateways)
- **Native Ollama REST API** (`/api/chat` & `/api/embed`)
- **Kontrolle auf Modellebene:**
  - Getrennte **Kontextlänge**, **max. Antwortlänge** und **Embedding-Limits** je Anbieter (inkl. `num_ctx` / `num_predict` für Ollama).
  - Unabhängige **Priorisierung für LLM vs. Embeddings** (z. B. OpenAI für LLM und lokales Ollama für Embeddings — oder durch Leerlassen einzelner Modellfelder eindeutig auf einen Anbieter festgelegt).
  - Optionaler **automatischer Ausfall-Fallback** bei Nichterreichbarkeit, Timeout oder Fehler, inklusive dynamischer Neukürzung auf das Kontextfenster des Fallback-Anbieters.
- **Automatisierte Jobs:** KI-gestützte OCR-Prüfung, Kategorisierung (Titel, Korrespondent, Typ, Tags, Zusammenfassung), semantische Vektorsuche und Extraktion von Fristen/Terminen.

### E-Mail-Import & Kalender
- **IMAP-Postfachabruf:** Automatischer Import eingehender E-Mails und Anhänge mit Deduplizierungs-Ledger und konfigurierbarer Aufbewahrungsfrist (`EMAIL_LEDGER_RETENTION_DAYS`).
- **KI-Kalender & Sync:** Automatische Terminvorschläge aus Dokumenten (z. B. Kündigungs- oder Zahlungsfristen) mit ICS-Export/Feed und CalDAV-Synchronisation.

### Verschlüsselter externer Objektspeicher (S3 / WebDAV)
- **Unterstützte Backends:** Lokales Dateisystem (Standard), **S3 / MinIO / Hetzner Object Storage** sowie **WebDAV** (z. B. Nextcloud, Hetzner Storage Box).
- **AES-256-GCM Client-Side-Verschlüsselung:** Alle Dateien auf externen Speichern werden vor dem Upload clientseitig mit AES-256-GCM authentifiziert verschlüsselt.
- **Metadatenfreie Objektbenennung:** Gespeichert wird ausschließlich unter opaken Hashes (`objects/<2hex>/<64hex>.bin`) — weder Dateinamen noch Dateiendungen oder Dateitypen sind auf dem externen Speicher erkennbar.
- **ENV-only Schlüsselverwaltung:** `STORAGE_ENCRYPTION_KEY` wird ausschließlich als Server-Umgebungsvariable gelesen und niemals in der Datenbank gespeichert oder im Webinterface abgefragt.
- **Integrierte Speichermigration:** Dokumente lassen sich direkt im Admin-Bereich zwischen lokalem Speicher, S3 und WebDAV migrieren.

### Datenbank, Sicherheit & Benutzerverwaltung
- **SQLite & MariaDB:** Läuft out-of-the-box mit SQLite (`./data/archivium.db`) oder skalierbar mit **MariaDB 10.11+ / 11.x** (voll Strict-Mode-kompatibel inkl. automatischer Schema-Erstellung und bidirektionalem Konvertierungs- & Migrationswerkzeug).
- **Rollen- & Rechteverwaltung (RBAC):** Granulare Berechtigungen sowie Benutzer- und Gruppenfreigaben auf Dokumentebene.
- **Moderne Authentifizierung:** Passwort-Login mit sicherer Ersteinrichtung (First-Run Admin Setup), **2FA (TOTP)**, **Passkeys (WebAuthn)**, **OIDC/SSO** (inkl. **Pocket ID** mit quantensicheren **ML-DSA-65 & ML-DSA-87** Signaturen) und scoped **API-Keys**.
- **Systemvariablen-Übersicht:** Alle per Server-ENV vorgegebenen Parameter (inkl. `PUID`, `PGID`, `TZ`) werden im Admin-Bereich transparent und schreibgeschützt (`ENV`-Lock) angezeigt.

---

## Schnellstart mit Docker (empfohlen)

Archivium wird als leichtgewichtiges Multi-Stage-Image auf Basis von `node:22-alpine` (`linux/amd64` & `linux/arm64`) gebaut. Beim Start richtet das integrierte Entrypoint-Skript automatisch die konfigurierte Zeitzone (`TZ`) sowie Benutzer- und Gruppen-ID (`PUID`/`PGID` inkl. Dateirechte auf `/app/data`) ein, wechselt via `su-exec` auf einen Non-Root-Prozess und überwacht den Dienst über einen eingebauten Healthcheck (`/api/v1/health` inkl. aktiver Datenbankprüfung).

### 1. Konfiguration anlegen

```bash
git clone https://github.com/<github-user>/<repo-name>.git
cd <repo-name>
cp .env.example .env
```

Passen Sie `.env` nach Bedarf an (für den lokalen SQLite-Start sind keine zusätzlichen Schlüssel erforderlich).

### 2. Container starten (lokaler Build)

```bash
docker compose up -d --build
```

Archivium ist anschließend unter `http://localhost:3000` erreichbar. Beim ersten Aufruf legen Sie über den Einrichtungsassistenten das initiale Administratorkonto fest (alternativ per `ADMIN_INITIAL_PASSWORD` in `.env`).

### Vorkompilierte Images aus der GitHub Container Registry (GHCR)

Die enthaltene GitHub-Actions-Pipeline (`.github/workflows/docker-image.yml`) baut bei jedem Push auf `main`/`master` sowie bei Versionstags (`v*.*.*`) automatisch Multi-Arch-Images (`linux/amd64` und `linux/arm64`):

```yaml
services:
  archivium:
    image: ghcr.io/<github-user>/<repo-name>:latest
    container_name: archivium
    restart: unless-stopped
    ports:
      - "3000:3000"
    environment:
      PUID: 1000
      PGID: 1000
      TZ: Europe/Berlin
    env_file:
      - .env
    volumes:
      - archivium_data:/app/data
    healthcheck:
      test:
        [
          "CMD",
          "node",
          "-e",
          "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/v1/health', { signal: AbortSignal.timeout(4000) }).then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))",
        ]
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 25s

volumes:
  archivium_data:
```

> **Hinweis zu Bind-Mounts (NAS / Unraid / Synology / Linux-Host):** Setzen Sie `PUID` und `PGID` auf die UID/GID Ihres Host-Benutzers (ermittelbar per `id`). Der Container passt die Berechtigungen auf `/app/data` beim Start automatisch an und läuft anschließend ohne Root-Rechte.

---

## Lokale Entwicklung

Voraussetzungen: **Node.js 22+** (sowie Build-Tools wie `python3`, `make`, `g++` für `better-sqlite3`, falls kein Prebuild vorliegt).

```bash
# Abhängigkeiten installieren
npm install

# Beispiel-Konfiguration kopieren
cp .env.example .env

# Entwicklungsserver (Express + Vite auf Port 3000) starten
npm run dev
```

Weitere Skripte:

| Befehl | Beschreibung |
| --- | --- |
| `npm run dev` | Startet Backend & Vite-Dev-Server auf Port `3000` |
| `npm run build` | Baut das Produktions-Frontend (`dist/`) |
| `npm run start` | Startet den Produktionsserver (`tsx server.ts`) |
| `npm run lint` | TypeScript-Typprüfung (`tsc --noEmit`) |

---

## Konfiguration & Umgebungsvariablen

Alle Einstellungen sind in `.env.example` dokumentiert. Variablen, die über die Server-Umgebung gesetzt sind, haben stets Vorrang vor Werten in der Datenbank und werden im Admin-Bereich als schreibgeschützt markiert.

### Container, Basis & Datenbank

| Variable | Standard | Beschreibung |
| --- | --- | --- |
| `PUID` / `PGID` | `1000` / `1000` | Linux-Benutzer- & Gruppen-ID im Docker-Container (dynamisches Mapping & Rechte auf `/app/data` via `su-exec`) |
| `TZ` | `Europe/Berlin` | IANA-Zeitzone für Zeitstempel, Kalender, Logs und geplante Jobs |
| `PORT` | `3000` | HTTP-Port des Servers |
| `APP_URL` | `""` | Öffentliche Basis-URL (empfohlen für OIDC-/SSO-Callbacks hinter einem Reverse-Proxy) |
| `DB_DRIVER` | `sqlite` | Datenbank-Engine: `sqlite` oder `mariadb` |
| `SQLITE_PATH` | `./data/archivium.db` | Pfad zur SQLite-Datenbankdatei (im Container `/app/data/archivium.db`) |
| `MARIADB_HOST`, `MARIADB_PORT`, `MARIADB_USER`, `MARIADB_PASSWORD`, `MARIADB_DATABASE`, `MARIADB_SSL` | — | Zugangsdaten bei `DB_DRIVER="mariadb"` (MariaDB 10.11+ / 11.x, Strict-Mode-kompatibel) |
| `OCR_LANGUAGE` | `deu+eng` | Tesseract-Sprachpakete (z. B. `deu`, `deu+eng`) |

### KI-Anbieter, Kontextlimits & Modell-Priorität

| Variable | Standard | Beschreibung |
| --- | --- | --- |
| `OPENAI_API_BASE_URL` / `OPENAI_API_KEY` | `""` | Basis-URL & Bearer-Key für OpenAI-kompatible APIs |
| `OPENAI_LLM_MODEL` / `OPENAI_EMBEDDING_MODEL` | `gpt-4o-mini` / `text-embedding-3-small` | Modellnamen (leer lassen = Aufgabe auf diesem Anbieter deaktivieren) |
| `OPENAI_CONTEXT_MAX_TOKENS` / `OPENAI_MAX_OUTPUT_TOKENS` / `OPENAI_EMBEDDING_MAX_TOKENS` | `32768` / `4096` / `8192` | Token-Limits für OpenAI-kompatible Anfragen |
| `OLLAMA_API_BASE_URL` / `OLLAMA_API_KEY` | `""` | Basis-URL für Ollama (API-Key optional bei Reverse-Proxy) |
| `OLLAMA_LLM_MODEL` / `OLLAMA_EMBEDDING_MODEL` | `llama3.2` / `nomic-embed-text` | Installierte Ollama-Modelle (leer lassen = Aufgabe deaktivieren) |
| `OLLAMA_CONTEXT_MAX_TOKENS` / `OLLAMA_MAX_OUTPUT_TOKENS` / `OLLAMA_EMBEDDING_MAX_TOKENS` | `8192` / `2048` / `2048` | Token-Limits für Ollama (`num_ctx`, `num_predict`, Embedding) |
| `AI_PREFER_LLM_PROVIDER` | `auto` | LLM-Priorität: `auto`, `openai-compatible` oder `ollama` |
| `AI_PREFER_EMBEDDING_PROVIDER` | `auto` | Embedding-Priorität: `auto`, `ollama` oder `openai-compatible` |
| `AI_FALLBACK_ON_ERROR` | `false` | `true` aktiviert automatisches Failover je Modelltyp bei Ausfall/Fehler |
| `AI_TRUNCATE_STRATEGY` | `head_tail` | Kürzung langer Dokumente: `head_tail` (Anfang + Ende) oder `head` |

### Externer Speicher (S3 / Hetzner Object Storage / WebDAV)

| Variable | Standard | Beschreibung |
| --- | --- | --- |
| `STORAGE_DRIVER` | `local` | Speicher-Backend: `local`, `s3` oder `webdav` |
| `STORAGE_ENCRYPTION_KEY` | `""` | **Pflicht für `s3`/`webdav`**: 64-stelliger Hex-Key (32 Byte) oder Passphrase für AES-256-GCM |
| `STORAGE_ALLOW_PRIVATE_ENDPOINTS` | `false` | Nur auf `true` setzen für lokale LAN-/Docker-Endpunkte (MinIO, Nextcloud) |
| `STORAGE_S3_ENDPOINT`, `STORAGE_S3_REGION`, `STORAGE_S3_BUCKET`, `STORAGE_S3_PREFIX`, `STORAGE_S3_ACCESS_KEY`, `STORAGE_S3_SECRET_KEY`, `STORAGE_S3_FORCE_PATH_STYLE` | `fsn1`, `archivium`, `true` | S3-/MinIO-/Hetzner-Object-Storage-Konfiguration (z. B. `https://fsn1.your-objectstorage.com`) |
| `STORAGE_WEBDAV_URL`, `STORAGE_WEBDAV_USERNAME`, `STORAGE_WEBDAV_PASSWORD`, `STORAGE_WEBDAV_PREFIX` | `archivium` | WebDAV-Konfiguration (Nextcloud, Hetzner Storage Box) |

### Sicherheit, SSO, E-Mail & Kalender

| Variable | Standard | Beschreibung |
| --- | --- | --- |
| `ADMIN_INITIAL_PASSWORD` | `""` | Optionales initiales Admin-Passwort (sonst Erst-Setup im Browser) |
| `AUTH_LOCAL_LOGIN_ENABLED` | `""` | Leer = Steuerung über Webinterface (**System → SSO**). Im Notfall auf `true` setzen, um den lokalen Login trotz DB-Deaktivierung sofort wieder freizuschalten (ENV übersteuert DB immer). |
| `SSO_CLIENT_SECRET` | `""` | Optionales OIDC Client Secret für vertrauliche SSO-Clients (für Pocket ID Public-Clients mit PKCE nicht erforderlich) |
| `SECRETS_ENCRYPTION_KEY` | `""` | Optionaler 256-Bit-Schlüssel zur AES-256-GCM-Verschlüsselung von im Webinterface gespeicherten Passwörtern/Secrets in der DB (fällt sonst auf `STORAGE_ENCRYPTION_KEY` zurück) |
| `PDF_PASSWORD_ENCRYPTION_KEY` | `""` | Optionaler 256-Bit-Schlüssel für persönliche PDF-Passwortlisten (fällt ohne Angabe kryptografisch getrennt auf `STORAGE_ENCRYPTION_KEY` zurück) |
| `CALDAV_USERNAME` / `CALDAV_PASSWORD` | `""` | Zugangsdaten für externe CalDAV-Synchronisation |
| `IMAP_PASSWORD` | `""` | Globaler Fallback für automatischen IMAP-E-Mail-Abruf |
| `EMAIL_LEDGER_RETENTION_DAYS` | `0` | Aufbewahrung des E-Mail-Deduplizierungs-Ledgers (`0` = unbegrenzt, sonst `7`–`36500` Tage) |

---

## SSO mit Pocket ID & Quantensicheren Signaturen (ML-DSA)

Archivium unterstützt **OpenID Connect (OIDC)** mit automatischer Discovery (`/.well-known/openid-configuration`), **PKCE (`S256`)**, `state`, `nonce` sowie kryptografischer JWKS-Prüfung für:

- **Quantensichere Algorithmen (NIST FIPS 204 / RFC 9864 `kty: "AKP"`):** `ML-DSA-65`, `ML-DSA-87`, `ML-DSA-44` (direkt kompatibel mit **Pocket ID**)
- **Klassische OIDC-Algorithmen:** `RS256`, `RS384`, `RS512`, `PS256`, `PS384`, `PS512`, `ES256`, `ES384`, `ES512`, `EdDSA`

**Einrichtung in 3 Schritten:**
1. Unter **System & Verwaltung → SSO** einen neuen OIDC-Anbieter anlegen (z. B. Issuer-URL `https://id.beispiel.de` und Client-ID aus Pocket ID).
2. Die angezeigte **Callback-URL** (`https://<ihre-domain>/api/v1/auth/sso/<id>/callback`) kopieren und in Pocket ID als Redirect URI eintragen.
3. Mit **„Discovery & ML-DSA testen“** prüfen, ob Discovery, PKCE und die ML-DSA-Schlüssel korrekt erkannt werden.

> **Kein Cookie-Größenproblem bei ML-DSA:** Die großen ML-DSA-65/87-ID-Token (ca. 4,8–6,5 KB) werden ausschließlich serverseitig im Backend verifiziert und sofort verworfen. Der Browser erhält lediglich ein kompaktes Archivium-Sitzungstoken im Arbeitsspeicher (`Authorization: Bearer`) — Cookies werden dafür nicht genutzt.

---

## Verschlüsselter Speicher, Backup & Wiederherstellung

### Verschlüsselungsschlüssel erzeugen

Vor der Aktivierung von S3 oder WebDAV muss `STORAGE_ENCRYPTION_KEY` in der `.env` bzw. den Container-Secrets hinterlegt werden:

```bash
openssl rand -hex 32
```

> **Wichtig:** Bewahren Sie `STORAGE_ENCRYPTION_KEY` (und falls separat gesetzt `PDF_PASSWORD_ENCRYPTION_KEY`) sicher im Backup/Passwortmanager auf. Ohne diesen Schlüssel können extern gespeicherte Dokumente nicht wieder entschlüsselt werden.

### Vollständiges Backup & Disaster Recovery

Für eine vollständige Wiederherstellung sichern Sie:
1. **Konfiguration & Secrets:** `.env` (insbesondere `STORAGE_ENCRYPTION_KEY`) und `docker-compose.yml`
2. **Datenbank:** SQLite-Datei (`/app/data/archivium.db`) bzw. MariaDB-Dump
3. **Dokumentenspeicher:** Lokales `/app/data`-Volume oder die verschlüsselten Dateien im S3-Bucket / WebDAV-Verzeichnis

**Besonderheiten bei externen Speichern:**
- **Zero-Knowledge-Backup:** Ein externes Backup-Programm (z. B. `rclone`, `restic`, `borg`) kann den S3-Bucket oder WebDAV-Ordner (sogar mit Read-Only-Zugangsdaten) 1:1 sichern, **ohne** den `STORAGE_ENCRYPTION_KEY` zu kennen.
- **Speicher-Portabilität (S3 ↔ WebDAV):** Da beide Backends identisch verschlüsselte Dateien unter demselben Objektpfad (`<prefix>/objects/<2hex>/<64hex>.bin`) ablegen, lässt sich ein S3-Backup direkt in ein WebDAV-Verzeichnis (oder umgekehrt) zurückspielen und mit derselben Datenbank und demselben `STORAGE_ENCRYPTION_KEY` nahtlos weiterverwenden.

---

## Tech-Stack

- **Frontend:** React 19, TypeScript, Tailwind CSS v4, Vite 8, `vite-plugin-pwa`, Lucide Icons
- **Backend:** Node.js 22, Express, `tsx`, Zod-Validierung, `@noble/post-quantum` (ML-DSA-65/87 OIDC-Verifikation)
- **Datenbank:** `better-sqlite3` (SQLite) & `mysql2` (MariaDB)
- **Dokumente & Ingestion:** `tesseract.js`, `pdf-parse`, `pdf-lib`, `@neslinesli93/qpdf-wasm`, `imapflow`, `mailparser`
- **Container:** Multi-Stage `node:22-alpine` mit `tini`, `su-exec` (`PUID`/`PGID`), `tzdata` (`TZ`), Healthcheck & GHCR-Workflow

---

## Lizenz

Dieses Projekt steht unter der **MIT-Lizenz**. Details finden Sie in der Datei [LICENSE](./LICENSE).
