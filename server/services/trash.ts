import type { DbAdapter } from '../db/adapter.ts';
import { removeArchivePdfFile } from './archivePdf.ts';
import { deleteDocumentFile } from './storage.ts';
import { resolveEffectiveAppSetting } from './systemVars.ts';

export const DEFAULT_TRASH_RETENTION_DAYS = 30;
export const MIN_TRASH_RETENTION_DAYS = 1;
export const MAX_TRASH_RETENTION_DAYS = 3650;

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

export function parseTrashRetentionDays(raw?: string | number | null): number {
  if (raw === null || raw === undefined) return DEFAULT_TRASH_RETENTION_DAYS;
  const trimmed = String(raw).trim();
  if (!trimmed) return DEFAULT_TRASH_RETENTION_DAYS;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed)) return DEFAULT_TRASH_RETENTION_DAYS;
  if (parsed === 0) return 0;
  if (parsed < MIN_TRASH_RETENTION_DAYS) return MIN_TRASH_RETENTION_DAYS;
  if (parsed > MAX_TRASH_RETENTION_DAYS) return MAX_TRASH_RETENTION_DAYS;
  return parsed;
}

export function formatSqlUtcTimestamp(date: Date): string {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

export function parseSqlUtcTimestamp(raw: string | null | undefined): Date | null {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  const iso = trimmed.includes('T')
    ? trimmed.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(trimmed)
      ? trimmed
      : `${trimmed}Z`
    : `${trimmed.replace(' ', 'T')}Z`;
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function computeTrashExpiryIso(
  deletedAt: string | null | undefined,
  retentionDays: number
): string | null {
  if (!deletedAt || retentionDays <= 0) return null;
  const d = parseSqlUtcTimestamp(deletedAt);
  if (!d) return null;
  return new Date(d.getTime() + retentionDays * 86_400_000).toISOString();
}

export async function loadEffectiveTrashRetentionConfig(
  db: DbAdapter
): Promise<{ retentionDays: number; lockedByEnv: boolean }> {
  const rows = await db.query<{ key: string; value: string }>(
    'SELECT key, value FROM app_settings WHERE key = ?',
    ['trash_retention_days']
  );
  const settingsMap: Record<string, string> = {};
  for (const r of rows) {
    settingsMap[r.key] = r.value;
  }
  const resolved = resolveEffectiveAppSetting('TRASH_RETENTION_DAYS', settingsMap);
  return {
    retentionDays: parseTrashRetentionDays(resolved.value),
    lockedByEnv: resolved.lockedByEnv,
  };
}

/**
 * Permanently deletes a document, its stored upload & archive files, and any linked calendar events.
 */
export async function permanentlyDeleteDocument(
  db: DbAdapter,
  documentId: number
): Promise<{ deleted: boolean; freedBytes: number }> {
  const row = await db.get<{
    id: number;
    stored_filename: string | null;
    archive_filename: string | null;
    file_size: number;
    archive_size: number;
  }>(
    'SELECT id, stored_filename, archive_filename, file_size, archive_size FROM documents WHERE id = ?',
    [documentId]
  );
  if (!row) {
    return { deleted: false, freedBytes: 0 };
  }

  if (row.stored_filename) {
    await deleteDocumentFile('uploads', row.stored_filename).catch((err) => {
      console.warn(`Upload-Datei konnte beim endgültigen Löschen (#${documentId}) nicht entfernt werden:`, err);
    });
  }
  if (row.archive_filename) {
    await removeArchivePdfFile(row.archive_filename).catch((err) => {
      console.warn(`Archiv-PDF konnte beim endgültigen Löschen (#${documentId}) nicht entfernt werden:`, err);
    });
  }

  await db.run('DELETE FROM calendar_events WHERE document_id = ?', [documentId]);
  await db.run('DELETE FROM documents WHERE id = ?', [documentId]);

  const freedBytes = Math.max(0, Number(row.file_size || 0)) + Math.max(0, Number(row.archive_size || 0));
  return { deleted: true, freedBytes };
}

export async function getTrashStats(db: DbAdapter): Promise<TrashStats> {
  const [agg, retentionCfg] = await Promise.all([
    db.get<{ cnt: number; total_bytes: number | null; oldest: string | null }>(
      `SELECT COUNT(*) AS cnt,
              COALESCE(SUM(COALESCE(file_size, 0) + COALESCE(archive_size, 0)), 0) AS total_bytes,
              MIN(deleted_at) AS oldest
       FROM documents
       WHERE deleted_at IS NOT NULL`
    ),
    loadEffectiveTrashRetentionConfig(db),
  ]);

  let expiredCount = 0;
  if (retentionCfg.retentionDays > 0 && Number(agg?.cnt || 0) > 0) {
    const cutoffSql = formatSqlUtcTimestamp(
      new Date(Date.now() - retentionCfg.retentionDays * 86_400_000)
    );
    const expRow = await db.get<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM documents WHERE deleted_at IS NOT NULL AND deleted_at < ?',
      [cutoffSql]
    );
    expiredCount = Number(expRow?.cnt || 0);
  }

  return {
    trashedCount: Number(agg?.cnt || 0),
    totalSizeBytes: Number(agg?.total_bytes || 0),
    oldestDeletedAt: agg?.oldest ? String(agg.oldest) : null,
    retentionDays: retentionCfg.retentionDays,
    retentionLockedByEnv: retentionCfg.lockedByEnv,
    expiredCount,
  };
}

export async function purgeExpiredTrashDocuments(
  db: DbAdapter,
  overrideRetentionDays?: number
): Promise<TrashPurgeResult> {
  const retentionDays =
    overrideRetentionDays !== undefined
      ? parseTrashRetentionDays(overrideRetentionDays)
      : (await loadEffectiveTrashRetentionConfig(db)).retentionDays;

  if (retentionDays <= 0) {
    const stats = await getTrashStats(db);
    return {
      retentionDays: 0,
      cutoffDate: null,
      deletedCount: 0,
      freedBytes: 0,
      remainingCount: stats.trashedCount,
    };
  }

  const cutoffDateObj = new Date(Date.now() - retentionDays * 86_400_000);
  const cutoffSql = formatSqlUtcTimestamp(cutoffDateObj);

  const expiredRows = await db.query<{ id: number }>(
    'SELECT id FROM documents WHERE deleted_at IS NOT NULL AND deleted_at < ? ORDER BY deleted_at ASC',
    [cutoffSql]
  );

  let deletedCount = 0;
  let freedBytes = 0;
  for (const row of expiredRows) {
    const result = await permanentlyDeleteDocument(db, Number(row.id));
    if (result.deleted) {
      deletedCount += 1;
      freedBytes += result.freedBytes;
    }
  }

  const stats = await getTrashStats(db);
  return {
    retentionDays,
    cutoffDate: cutoffDateObj.toISOString(),
    deletedCount,
    freedBytes,
    remainingCount: stats.trashedCount,
  };
}

let lastPeriodicTrashPurgeMs = 0;
const PERIODIC_TRASH_PURGE_INTERVAL_MS = 60 * 60 * 1000; // every hour

export async function runPeriodicTrashPurge(db: DbAdapter): Promise<void> {
  const now = Date.now();
  if (now - lastPeriodicTrashPurgeMs < PERIODIC_TRASH_PURGE_INTERVAL_MS) {
    return;
  }
  lastPeriodicTrashPurgeMs = now;
  const result = await purgeExpiredTrashDocuments(db);
  if (result.deletedCount > 0) {
    console.log(
      `Trash retention purge (${result.retentionDays}d): permanently deleted ${result.deletedCount} expired document(s).`
    );
  }
}
