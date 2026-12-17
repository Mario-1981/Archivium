import crypto from 'node:crypto';
import type { DbAdapter } from '../db/adapter.ts';
import {
  assertSafeExternalUrl,
  canAccessDocument,
  hasPermission,
  loadAuthUser,
} from './security.ts';
import {
  encryptSecret,
  getDbEncryptedAppSecret,
  inspectRowEncryptedSecret,
} from './secretVault.ts';

export type CalendarSyncSourceType = 'ics_url' | 'caldav';
export type CalendarSyncDirection = 'pull' | 'push' | 'bidirectional';

export interface CalendarSyncSourceRow {
  id: number;
  owner_id: number;
  name: string;
  source_type: CalendarSyncSourceType;
  url: string;
  sync_direction: CalendarSyncDirection;
  auth_username: string;
  auth_password_enc?: string | null;
  color: string;
  auto_sync_minutes: number;
  enabled: number;
  last_synced_at: string | null;
  last_sync_status: string;
  last_sync_message: string;
  last_event_count: number;
  created_at: string;
}

export interface ExportableCalendarEvent {
  id: number;
  document_id?: number | null;
  document_title?: string | null;
  document_asn?: string | null;
  title: string;
  description: string;
  event_date: string;
  event_time: string | null;
  category: string;
  ai_extracted: number;
  status: string;
  reminder_days: number;
  external_uid?: string | null;
  sync_source_id?: number | null;
  external_source_name?: string | null;
  created_at?: string | null;
}

export interface ParsedIcsEvent {
  uid: string;
  title: string;
  description: string;
  eventDate: string; // YYYY-MM-DD
  eventTime: string | null; // HH:MM or null for all-day
  category: string;
  status: 'confirmed' | 'pending_review';
}

export interface SyncRunResult {
  sourceId: number;
  sourceName: string;
  pulledCreated: number;
  pulledUpdated: number;
  pulledRemoved: number;
  pushedCount: number;
  totalRemoteEvents: number;
  message: string;
  syncedAt: string;
}

// Runtime in-memory cache paired with AES-256-GCM DB persistence in calendar_sync_sources.auth_password_enc
const runtimeSyncPasswords = new Map<number, string>();

export function getCalendarSyncPasswordScope(sourceId: number): string {
  return `caldav:source:${sourceId}`;
}

export function encryptCalendarSyncPassword(sourceId: number, password: string): string {
  return encryptSecret(getCalendarSyncPasswordScope(sourceId), password);
}

export async function saveCalendarSyncPassword(
  db: DbAdapter,
  sourceId: number,
  password: string | null | undefined
): Promise<void> {
  if (typeof password === 'string' && password.length > 0) {
    const encrypted = encryptCalendarSyncPassword(sourceId, password);
    await db.run(
      'UPDATE calendar_sync_sources SET auth_password_enc = ? WHERE id = ?',
      [encrypted, sourceId]
    );
    runtimeSyncPasswords.set(sourceId, password);
  }
}

export async function clearSavedCalendarSyncPassword(
  db: DbAdapter,
  sourceId: number
): Promise<void> {
  runtimeSyncPasswords.delete(sourceId);
  await db.run("UPDATE calendar_sync_sources SET auth_password_enc = '' WHERE id = ?", [sourceId]);
}

export function setRuntimeCalendarSyncPassword(sourceId: number, password?: string | null): void {
  if (typeof password === 'string' && password.length > 0) {
    runtimeSyncPasswords.set(sourceId, password);
  }
}

export function clearRuntimeCalendarSyncPassword(sourceId: number): void {
  runtimeSyncPasswords.delete(sourceId);
}

export function hasCalendarSyncPassword(
  source: CalendarSyncSourceRow | number,
  globalDbCaldavPasswordSet = false
): {
  hasPassword: boolean;
  fromEnv: boolean;
  storedInDb: boolean;
  decryptionUnavailable: boolean;
} {
  const sourceId = typeof source === 'number' ? source : source.id;
  const fromEnv = Boolean((process.env.CALDAV_PASSWORD || '').trim());
  const inMemory = runtimeSyncPasswords.has(sourceId);
  const inspected =
    typeof source === 'number'
      ? { value: null, storedInDb: false, decryptionUnavailable: false }
      : inspectRowEncryptedSecret(getCalendarSyncPasswordScope(sourceId), source.auth_password_enc);

  const hasRowPassword = Boolean(inspected.value) || inMemory;
  const hasPassword = hasRowPassword || fromEnv || globalDbCaldavPasswordSet;
  return {
    hasPassword,
    fromEnv: !hasRowPassword && fromEnv,
    storedInDb: inspected.storedInDb || (!hasRowPassword && !fromEnv && globalDbCaldavPasswordSet),
    decryptionUnavailable: !inMemory && inspected.decryptionUnavailable,
  };
}

async function resolveCalendarSyncCredentials(
  db: DbAdapter,
  source: CalendarSyncSourceRow,
  overridePassword?: string
): Promise<{ username: string; password: string }> {
  const envUser = (process.env.CALDAV_USERNAME || '').trim();
  const envPass = (process.env.CALDAV_PASSWORD || '').trim();
  const username = (source.auth_username || '').trim() || envUser;

  if (typeof overridePassword === 'string' && overridePassword.length > 0) {
    return { username, password: overridePassword };
  }

  const inspected = inspectRowEncryptedSecret(
    getCalendarSyncPasswordScope(source.id),
    source.auth_password_enc
  );
  if (inspected.value) {
    return { username, password: inspected.value };
  }

  const inMemory = runtimeSyncPasswords.get(source.id);
  if (inMemory) {
    return { username, password: inMemory };
  }

  if (envPass) {
    return { username, password: envPass };
  }

  const globalDbSecret = await getDbEncryptedAppSecret(db, 'CALDAV_PASSWORD');
  return { username, password: globalDbSecret.value || '' };
}

// --- RFC 5545 URL Normalization & SSRF-Safe Fetch ---

export function normalizeExternalCalendarUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('Bitte eine gültige Kalender-URL angeben.');
  }
  let normalized = trimmed;
  if (/^webcals:\/\//i.test(normalized)) {
    normalized = `https://${normalized.slice('webcals://'.length)}`;
  } else if (/^webcal:\/\//i.test(normalized)) {
    normalized = `http://${normalized.slice('webcal://'.length)}`;
  }
  const parsed = assertSafeExternalUrl(normalized);
  return parsed.toString();
}

export function redactUrlForError(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return 'externer Kalender';
  }
}

const MAX_ICS_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_REDIRECTS = 3;

async function readLimitedText(response: Response, maxBytes: number): Promise<string> {
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error('Die externe Kalenderdatei überschreitet das Limit von 2 MB.');
    }
  }
  if (!response.body) {
    return '';
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error('Die externe Kalenderdatei überschreitet das Limit von 2 MB.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}

async function safeExternalFetch(
  initialUrl: string,
  init: {
    method: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  }
): Promise<{ response: Response; finalUrl: string }> {
  let currentUrl = normalizeExternalCalendarUrl(initialUrl);
  const initialOrigin = new URL(currentUrl).origin;
  const timeoutMs = init.timeoutMs ?? 10000;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const headers: Record<string, string> = { ...(init.headers || {}) };
    if (new URL(currentUrl).origin !== initialOrigin) {
      delete headers.Authorization;
      delete headers.authorization;
    }

    const response = await fetch(currentUrl, {
      method: init.method,
      headers,
      body: init.body,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location || hop === MAX_REDIRECTS) {
        throw new Error('Zu viele Weiterleitungen beim Abruf des externen Kalenders.');
      }
      const nextResolved = new URL(location, currentUrl).toString();
      currentUrl = normalizeExternalCalendarUrl(nextResolved);
      continue;
    }

    return { response, finalUrl: currentUrl };
  }

  throw new Error('Externer Kalender konnte nicht erreicht werden.');
}

// --- RFC 5545 iCalendar Generator ---

function escapeIcsText(value: string): string {
  return value
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

function foldIcsLine(line: string): string {
  // RFC 5545 §3.1: Lines should be folded at <= 75 octets with CRLF + single space
  const buf = Buffer.from(line, 'utf8');
  if (buf.byteLength <= 75) return line;

  const parts: string[] = [];
  let current = '';
  let currentBytes = 0;
  const limitFirst = 75;
  const limitNext = 74; // account for leading space

  for (const ch of line) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    const limit = parts.length === 0 ? limitFirst : limitNext;
    if (currentBytes + chBytes > limit && current.length > 0) {
      parts.push(parts.length === 0 ? current : ` ${current}`);
      current = ch;
      currentBytes = chBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) {
    parts.push(parts.length === 0 ? current : ` ${current}`);
  }
  return parts.join('\r\n');
}

function formatIcsUtcStamp(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return `${y}${m}${d}T${hh}${mm}${ss}Z`;
}

function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
    dt.getUTCDate()
  ).padStart(2, '0')}`;
}

function addOneHour(isoDate: string, timeHm: string): { date: string; time: string } {
  const [y, m, d] = isoDate.split('-').map(Number);
  const [hh, mm] = timeHm.split(':').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1, (hh || 0) + 1, mm || 0, 0));
  const outDate = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
    dt.getUTCDate()
  ).padStart(2, '0')}`;
  const outTime = `${String(dt.getUTCHours()).padStart(2, '0')}:${String(
    dt.getUTCMinutes()
  ).padStart(2, '0')}`;
  return { date: outDate, time: outTime };
}

export function buildEventUid(ev: ExportableCalendarEvent): string {
  if (ev.external_uid && ev.external_uid.trim()) {
    return ev.external_uid.trim().replace(/[\r\n]/g, '');
  }
  return `archivium-event-${ev.id}@archivium.local`;
}

export function generateIcsCalendar(
  events: ExportableCalendarEvent[],
  calendarName = 'Archivium Fristen & Termine'
): string {
  const nowStamp = formatIcsUtcStamp(new Date());
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Archivium DMS//Kalender & Fristen//DE',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calendarName)}`,
    'X-WR-TIMEZONE:Europe/Berlin',
  ];

  for (const ev of events) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ev.event_date)) continue;

    const uid = buildEventUid(ev);
    const dateCompact = ev.event_date.replace(/-/g, '');
    const validTime =
      ev.event_time && /^\d{2}:\d{2}/.test(ev.event_time.trim())
        ? ev.event_time.trim().slice(0, 5)
        : null;

    const descParts: string[] = [];
    if (ev.description?.trim()) {
      descParts.push(ev.description.trim());
    }
    if (ev.document_asn || ev.document_title) {
      const docLabel = [ev.document_asn, ev.document_title].filter(Boolean).join(' — ');
      descParts.push(`Verknüpftes Dokument: ${docLabel}`);
    }
    if (ev.ai_extracted) {
      descParts.push('Quelle: Automatisch aus Dokument erkannt (Archivium)');
    } else if (ev.external_source_name) {
      descParts.push(`Synchronisiert von: ${ev.external_source_name}`);
    }

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${escapeIcsText(uid)}`);
    lines.push(`DTSTAMP:${nowStamp}`);

    if (validTime) {
      const timeCompact = validTime.replace(':', '') + '00';
      const end = addOneHour(ev.event_date, validTime);
      const endCompact = `${end.date.replace(/-/g, '')}T${end.time.replace(':', '')}00`;
      lines.push(`DTSTART;TZID=Europe/Berlin:${dateCompact}T${timeCompact}`);
      lines.push(`DTEND;TZID=Europe/Berlin:${endCompact}`);
    } else {
      const nextDayCompact = addDaysIso(ev.event_date, 1).replace(/-/g, '');
      lines.push(`DTSTART;VALUE=DATE:${dateCompact}`);
      lines.push(`DTEND;VALUE=DATE:${nextDayCompact}`);
    }

    lines.push(`SUMMARY:${escapeIcsText(ev.title || 'Archivium Termin')}`);
    if (descParts.length > 0) {
      lines.push(`DESCRIPTION:${escapeIcsText(descParts.join('\n'))}`);
    }
    if (ev.category?.trim()) {
      lines.push(`CATEGORIES:${escapeIcsText(ev.category.trim())}`);
    }
    lines.push(`STATUS:${ev.status === 'pending_review' ? 'TENTATIVE' : 'CONFIRMED'}`);

    const reminderDays = Number(ev.reminder_days || 0);
    if (Number.isInteger(reminderDays) && reminderDays > 0 && reminderDays <= 90) {
      lines.push('BEGIN:VALARM');
      lines.push('ACTION:DISPLAY');
      lines.push(`DESCRIPTION:${escapeIcsText(`Erinnerung: ${ev.title || 'Archivium Termin'}`)}`);
      lines.push(`TRIGGER:-P${reminderDays}D`);
      lines.push('END:VALARM');
    }

    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return lines.map(foldIcsLine).join('\r\n') + '\r\n';
}

// --- RFC 5545 iCalendar Parser ---

function unescapeIcsText(raw: string): string {
  return raw
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\');
}

function parseIcsDateTime(value: string): { eventDate: string; eventTime: string | null } | null {
  const cleaned = value.trim();
  // Format: YYYYMMDD
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(cleaned);
  if (dateOnly) {
    return {
      eventDate: `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}`,
      eventTime: null,
    };
  }
  // Format: YYYYMMDDTHHMMSS(Z)?
  const dateTime = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/i.exec(cleaned);
  if (dateTime) {
    const [, y, m, d, hh, mm, ss, isUtc] = dateTime;
    if (isUtc) {
      // Convert UTC timestamp to Europe/Berlin wall time using Intl
      const utcDate = new Date(
        Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss || '0'))
      );
      if (!Number.isNaN(utcDate.getTime())) {
        try {
          const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Europe/Berlin',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          }).formatToParts(utcDate);
          const get = (type: string) => parts.find((p) => p.type === type)?.value || '';
          const h = get('hour') === '24' ? '00' : get('hour');
          return {
            eventDate: `${get('year')}-${get('month')}-${get('day')}`,
            eventTime: `${h}:${get('minute')}`,
          };
        } catch {
          // fallback below
        }
      }
    }
    return {
      eventDate: `${y}-${m}-${d}`,
      eventTime: `${hh}:${mm}`,
    };
  }
  return null;
}

export function parseIcsEvents(icsText: string, maxEvents = 500): ParsedIcsEvent[] {
  // Unfold RFC 5545 folded lines: CRLF or LF followed by a single space or horizontal tab
  const unfolded = icsText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n[ \t]/g, '');

  const rawLines = unfolded.split('\n');
  const results: ParsedIcsEvent[] = [];

  let inEvent = false;
  let inNestedComponent = 0;
  let current: Record<string, string> = {};

  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (!line) continue;

    const upper = line.toUpperCase();
    if (upper === 'BEGIN:VEVENT') {
      inEvent = true;
      inNestedComponent = 0;
      current = {};
      continue;
    }

    if (!inEvent) continue;

    if (upper.startsWith('BEGIN:')) {
      inNestedComponent += 1;
      continue;
    }

    if (upper === 'END:VEVENT') {
      inEvent = false;
      inNestedComponent = 0;

      const statusRaw = (current.STATUS || '').toUpperCase();
      if (statusRaw === 'CANCELLED') {
        continue;
      }

      const dtParsed = current.DTSTART ? parseIcsDateTime(current.DTSTART) : null;
      if (!dtParsed) continue;

      const title = unescapeIcsText(current.SUMMARY || '').trim().slice(0, 200) || 'Externer Termin';
      const descParts: string[] = [];
      if (current.DESCRIPTION) {
        descParts.push(unescapeIcsText(current.DESCRIPTION).trim());
      }
      if (current.LOCATION) {
        const loc = unescapeIcsText(current.LOCATION).trim();
        if (loc) descParts.push(`Ort: ${loc}`);
      }
      const description = descParts.join('\n').slice(0, 1500);

      const categoryRaw = current.CATEGORIES
        ? unescapeIcsText(current.CATEGORIES.split(',')[0] || '').trim()
        : '';
      const category = categoryRaw.slice(0, 60) || 'Externer Termin';

      const uid =
        (current.UID || '').trim().slice(0, 240) ||
        `imported-${crypto
          .createHash('sha256')
          .update(`${dtParsed.eventDate}|${dtParsed.eventTime || ''}|${title}`)
          .digest('hex')
          .slice(0, 24)}`;

      results.push({
        uid,
        title,
        description,
        eventDate: dtParsed.eventDate,
        eventTime: dtParsed.eventTime,
        category,
        status: statusRaw === 'TENTATIVE' ? 'pending_review' : 'confirmed',
      });

      if (results.length >= maxEvents) {
        break;
      }
      continue;
    }

    if (upper.startsWith('END:')) {
      inNestedComponent = Math.max(0, inNestedComponent - 1);
      continue;
    }

    // Ignore VALARM properties inside VEVENT
    if (inNestedComponent > 0) continue;

    // Parse property line: NAME(;PARAM=VAL)*:VALUE
    let colonIdx = -1;
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') inQuotes = !inQuotes;
      else if (ch === ':' && !inQuotes) {
        colonIdx = i;
        break;
      }
    }
    if (colonIdx === -1) continue;

    const headerPart = line.slice(0, colonIdx);
    const valuePart = line.slice(colonIdx + 1);
    const propName = headerPart.split(';')[0].trim().toUpperCase();

    if (
      propName === 'UID' ||
      propName === 'SUMMARY' ||
      propName === 'DESCRIPTION' ||
      propName === 'DTSTART' ||
      propName === 'CATEGORIES' ||
      propName === 'STATUS' ||
      propName === 'LOCATION'
    ) {
      current[propName] = valuePart;
    }
  }

  return results;
}

// --- CalDAV XML Helper ---

function decodeXmlEntities(xml: string): string {
  return xml
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function extractIcsBlocksFromCalDavXml(xml: string): string[] {
  const blocks: string[] = [];
  const regex = /<(?:[a-zA-Z0-9_-]+:)?calendar-data[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?calendar-data>/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(xml)) !== null) {
    let raw = match[1].trim();
    if (raw.startsWith('<![CDATA[') && raw.endsWith(']]>')) {
      raw = raw.slice(9, -3);
    } else {
      raw = decodeXmlEntities(raw);
    }
    if (raw.includes('BEGIN:VCALENDAR') || raw.includes('BEGIN:VEVENT')) {
      blocks.push(raw);
    }
  }
  return blocks;
}

function buildBasicAuthHeader(username: string, password: string): string | null {
  if (!username && !password) return null;
  return `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;
}

async function fetchRemoteEventsForSource(
  db: DbAdapter,
  source: CalendarSyncSourceRow,
  overridePassword?: string
): Promise<ParsedIcsEvent[]> {
  const creds = await resolveCalendarSyncCredentials(db, source, overridePassword);
  const authHeader = buildBasicAuthHeader(creds.username, creds.password);

  if (source.source_type === 'caldav') {
    const headers: Record<string, string> = {
      Depth: '1',
      'Content-Type': 'application/xml; charset=utf-8',
      Accept: 'application/xml, text/xml, text/calendar',
      'User-Agent': 'Archivium-DMS-CalendarSync/1.0',
    };
    if (authHeader) headers.Authorization = authHeader;

    const reportBody = `<?xml version="1.0" encoding="utf-8" ?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop>
    <d:getetag />
    <c:calendar-data />
  </d:prop>
  <c:filter>
    <c:comp-filter name="VCALENDAR">
      <c:comp-filter name="VEVENT" />
    </c:comp-filter>
  </c:filter>
</c:calendar-query>`;

    const { response } = await safeExternalFetch(source.url, {
      method: 'REPORT',
      headers,
      body: reportBody,
      timeoutMs: 12000,
    });

    if (response.ok || response.status === 207) {
      const text = await readLimitedText(response, MAX_ICS_BYTES);
      if (text.includes('BEGIN:VCALENDAR') && !text.includes('<')) {
        return parseIcsEvents(text);
      }
      const blocks = extractIcsBlocksFromCalDavXml(text);
      const parsed: ParsedIcsEvent[] = [];
      for (const block of blocks) {
        parsed.push(...parseIcsEvents(block));
        if (parsed.length >= 500) break;
      }
      return parsed.slice(0, 500);
    }

    // Some CalDAV endpoints return full ICS on GET if REPORT is not enabled
    if (response.status === 405 || response.status === 501) {
      const getHeaders: Record<string, string> = {
        Accept: 'text/calendar, text/plain',
        'User-Agent': 'Archivium-DMS-CalendarSync/1.0',
      };
      if (authHeader) getHeaders.Authorization = authHeader;
      const fallback = await safeExternalFetch(source.url, {
        method: 'GET',
        headers: getHeaders,
        timeoutMs: 12000,
      });
      if (!fallback.response.ok) {
        throw new Error(
          `CalDAV-Server (${redactUrlForError(source.url)}) antwortete mit HTTP ${fallback.response.status}.`
        );
      }
      const text = await readLimitedText(fallback.response, MAX_ICS_BYTES);
      return parseIcsEvents(text);
    }

    throw new Error(
      `CalDAV-Abruf (${redactUrlForError(source.url)}) fehlgeschlagen: HTTP ${response.status}.`
    );
  }

  // Standard ICS / Webcal GET
  const headers: Record<string, string> = {
    Accept: 'text/calendar, text/plain, */*',
    'User-Agent': 'Archivium-DMS-CalendarSync/1.0',
  };
  if (authHeader) headers.Authorization = authHeader;

  const { response } = await safeExternalFetch(source.url, {
    method: 'GET',
    headers,
    timeoutMs: 12000,
  });

  if (!response.ok) {
    throw new Error(
      `Externer ICS-Feed (${redactUrlForError(source.url)}) antwortete mit HTTP ${response.status}.`
    );
  }

  const text = await readLimitedText(response, MAX_ICS_BYTES);
  if (!text.includes('BEGIN:VCALENDAR') && !text.includes('BEGIN:VEVENT')) {
    throw new Error('Die abgerufene Datei enthält keine gültigen iCalendar-Daten (BEGIN:VCALENDAR fehlt).');
  }
  return parseIcsEvents(text);
}

async function pushLocalEventsToCalDav(
  db: DbAdapter,
  source: CalendarSyncSourceRow,
  overridePassword?: string
): Promise<number> {
  const creds = await resolveCalendarSyncCredentials(db, source, overridePassword);
  const authHeader = buildBasicAuthHeader(creds.username, creds.password);

  const ownerUser = await loadAuthUser(db, source.owner_id);
  if (!ownerUser || !ownerUser.is_active || !hasPermission(ownerUser, 'calendar.read')) {
    return 0;
  }

  const candidateEvents = await db.query<ExportableCalendarEvent & { owner_id?: number | null }>(
    `SELECT e.*, d.title as document_title, d.archive_serial_number as document_asn
     FROM calendar_events e
     LEFT JOIN documents d ON d.id = e.document_id
     WHERE e.sync_source_id IS NULL
       AND e.status != 'dismissed'
       AND (e.document_id IS NULL OR d.deleted_at IS NULL)
     ORDER BY e.event_date ASC`
  );

  const localEvents: ExportableCalendarEvent[] = [];
  for (const ev of candidateEvents) {
    if (localEvents.length >= 100) break;
    if (ev.document_id !== null && ev.document_id !== undefined) {
      if (await canAccessDocument(db, ownerUser, Number(ev.document_id), 'read')) {
        localEvents.push(ev);
      }
    }
  }

  const baseUrl = normalizeExternalCalendarUrl(source.url).replace(/\/+$/, '');
  let pushed = 0;

  for (const ev of localEvents) {
    const uid = buildEventUid(ev);
    const safeFileSlug = uid.replace(/[^a-zA-Z0-9._@-]/g, '_');
    const targetUrl = `${baseUrl}/${encodeURIComponent(safeFileSlug)}.ics`;
    const icsPayload = generateIcsCalendar([ev], source.name);

    const headers: Record<string, string> = {
      'Content-Type': 'text/calendar; charset=utf-8',
      'User-Agent': 'Archivium-DMS-CalendarSync/1.0',
    };
    if (authHeader) headers.Authorization = authHeader;

    const { response } = await safeExternalFetch(targetUrl, {
      method: 'PUT',
      headers,
      body: icsPayload,
      timeoutMs: 8000,
    });

    if (!response.ok && response.status !== 201 && response.status !== 204) {
      throw new Error(
        `CalDAV-Upload für „${ev.title}“ fehlgeschlagen (HTTP ${response.status}).`
      );
    }
    pushed += 1;
  }

  return pushed;
}

export async function syncExternalCalendarSource(
  db: DbAdapter,
  source: CalendarSyncSourceRow,
  overridePassword?: string
): Promise<SyncRunResult> {
  const syncedAt = new Date().toISOString();
  let pulledCreated = 0;
  let pulledUpdated = 0;
  let pulledRemoved = 0;
  let pushedCount = 0;
  let totalRemoteEvents = 0;

  try {
    const shouldPull =
      source.source_type === 'ics_url' ||
      source.sync_direction === 'pull' ||
      source.sync_direction === 'bidirectional';

    const shouldPush =
      source.source_type === 'caldav' &&
      (source.sync_direction === 'push' || source.sync_direction === 'bidirectional');

    if (shouldPull) {
      const remoteEvents = await fetchRemoteEventsForSource(db, source, overridePassword);
      totalRemoteEvents = remoteEvents.length;

      // Avoid echoing back our own pushed Archivium events during bidirectional CalDAV sync
      const filteredRemote = remoteEvents.filter(
        (ev) => !ev.uid.startsWith('archivium-event-')
      );

      const existingRows = await db.query<{
        id: number;
        external_uid: string | null;
      }>(
        'SELECT id, external_uid FROM calendar_events WHERE sync_source_id = ?',
        [source.id]
      );
      const existingByUid = new Map<string, number>();
      for (const r of existingRows) {
        if (r.external_uid) existingByUid.set(r.external_uid, r.id);
      }

      const seenUids = new Set<string>();

      for (const ev of filteredRemote) {
        seenUids.add(ev.uid);
        const existingId = existingByUid.get(ev.uid);
        if (existingId) {
          await db.run(
            `UPDATE calendar_events
             SET title = ?, description = ?, event_date = ?, event_time = ?, category = ?, status = ?, external_source_name = ?
             WHERE id = ?`,
            [
              ev.title,
              ev.description,
              ev.eventDate,
              ev.eventTime,
              ev.category,
              ev.status,
              source.name,
              existingId,
            ]
          );
          pulledUpdated += 1;
        } else {
          await db.run(
            `INSERT INTO calendar_events
              (document_id, owner_id, title, description, event_date, event_time, category, ai_extracted, status, reminder_days, external_uid, sync_source_id, external_source_name)
             VALUES (NULL, ?, ?, ?, ?, ?, ?, 0, ?, 1, ?, ?, ?)`,
            [
              source.owner_id,
              ev.title,
              ev.description,
              ev.eventDate,
              ev.eventTime,
              ev.category,
              ev.status,
              ev.uid,
              source.id,
              source.name,
            ]
          );
          pulledCreated += 1;
        }
      }

      // Prune events deleted from the remote calendar
      for (const [uid, id] of existingByUid.entries()) {
        if (!seenUids.has(uid)) {
          await db.run('DELETE FROM calendar_events WHERE id = ?', [id]);
          pulledRemoved += 1;
        }
      }
    }

    if (shouldPush) {
      pushedCount = await pushLocalEventsToCalDav(db, source, overridePassword);
    }

    const summaryParts: string[] = [];
    if (shouldPull) {
      summaryParts.push(
        `${pulledCreated} neu, ${pulledUpdated} aktualisiert${
          pulledRemoved > 0 ? `, ${pulledRemoved} entfernt` : ''
        }`
      );
    }
    if (shouldPush) {
      summaryParts.push(`${pushedCount} lokale Termine hochgeladen`);
    }
    const message = summaryParts.join(' · ') || 'Synchronisation abgeschlossen';

    await db.run(
      `UPDATE calendar_sync_sources
       SET last_synced_at = ?, last_sync_status = 'ok', last_sync_message = ?, last_event_count = ?
       WHERE id = ?`,
      [syncedAt, message, shouldPull ? pulledCreated + pulledUpdated : pushedCount, source.id]
    );

    return {
      sourceId: source.id,
      sourceName: source.name,
      pulledCreated,
      pulledUpdated,
      pulledRemoved,
      pushedCount,
      totalRemoteEvents,
      message,
      syncedAt,
    };
  } catch (err: unknown) {
    const errMsg =
      err instanceof Error ? err.message.slice(0, 400) : 'Unbekannter Synchronisationsfehler.';
    await db.run(
      `UPDATE calendar_sync_sources
       SET last_synced_at = ?, last_sync_status = 'error', last_sync_message = ?
       WHERE id = ?`,
      [syncedAt, errMsg, source.id]
    );
    throw new Error(errMsg);
  }
}

export async function runDueCalendarSyncs(db: DbAdapter): Promise<void> {
  const sources = await db.query<CalendarSyncSourceRow>(
    `SELECT * FROM calendar_sync_sources WHERE enabled = 1 AND auto_sync_minutes > 0`
  );
  const nowMs = Date.now();
  for (const src of sources) {
    const lastMs = src.last_synced_at ? Date.parse(src.last_synced_at) : 0;
    const dueMs = src.auto_sync_minutes * 60 * 1000;
    if (!lastMs || Number.isNaN(lastMs) || nowMs - lastMs >= dueMs) {
      try {
        await syncExternalCalendarSource(db, src);
      } catch (err) {
        console.warn(`Auto calendar sync failed for source #${src.id}:`, err instanceof Error ? err.message : err);
      }
    }
  }
}
